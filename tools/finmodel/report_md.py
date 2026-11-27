# -*- coding: utf-8 -*-
"""Тексты finmodel.md и finmodel-brief.md из finmodel-data.json.

Все числа отчёта берутся из JSON, поэтому текст и данные не расходятся:
проверка сравнивает файлы с результатом render(json) и render_brief(json).
"""
import re

NB = "&nbsp;"
MINUS = "−"
SCEN = ["pess", "base", "opt"]
SCEN_RU = {"pess": "Пессимистичный", "base": "Базовый", "opt": "Оптимистичный"}
MONTHS_RU = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август",
             "сентябрь", "октябрь", "ноябрь", "декабрь"]

REV = [("credit_bridge", "R1", "Кредит: «мостик» до выплаты"),
       ("credit_installment", "R2", "Кредит: рассрочка крупного платежа"),
       ("savings_goals", "R3", "Накопительные цели (маржа на остатки)"),
       ("salary_retention", "R4", "Удержание зарплатных клиентов"),
       ("card_interchange", "R5", "Траты по карте банка (интерчейндж)"),
       ("partner_offers", "R6", "Партнёрские офферы"),
       ("early_collection", "R7", "Экономия: раннее взыскание"),
       ("credit_card_losses", "R8", "Экономия: потери по кредитным картам"),
       ("contact_center", "R9", "Экономия: обращения в контакт-центр"),
       ("scenario_payday_savings", "R10", "Сценарий выплаты: остатки на накопительных счетах"),
       ("scenario_retention", "R11", "Сценарии: удержание зарплатных клиентов"),
       ("scenario_purchase_credit_card", "R12", "Расчёт покупки: кредитная карта"),
       ("scenario_purchase_installment", "R13", "Расчёт покупки: рассрочка"),
       ("scoring_calendar_features", "R14", "Скоринг по признакам календаря")]
SCEN_REV = REV[9:]
REV_CODE = {c: k for k, c, _ in REV}
COST = [("product_team", "C1", "Команда продукта"),
        ("bank_it_integration", "C2", "ИТ банка: интеграции"),
        ("infrastructure", "C3", "Инфраструктура в контуре банка"),
        ("support", "C4", "Поддержка"),
        ("legal_and_security_review", "C5", "Юридическая и ИБ-проверка"),
        ("in_app_marketing", "C6", "Маркетинг в приложении"),
        ("scenarios", "C7", "Сценарии: интеграции, сопровождение, юридическая проверка, обращения")]

# Номера разделов (ссылки в тексте строятся из них).
(SEC_MODEL, SEC_CHANNEL, SEC_SCEN, SEC_PL, SEC_UE, SEC_CLIENT, SEC_SENS, SEC_PILOT, SEC_ASSUME, SEC_NOT,
 SEC_SRC) = range(1, 12)

# Правило импорта выписок — словами, а не кодом.
IMPORT_RULE = "правило: выписка может только уменьшить или убрать кредитное предложение"


def num(x, d=1, plus=False):
    if x is None:
        return "—"
    neg = x < 0
    v = abs(x)
    s = "%.*f" % (d, v)
    if d > 0:
        ip, fp = s.split(".")
    else:
        ip, fp = s, ""
    groups = []
    while len(ip) > 3:
        groups.insert(0, ip[-3:])
        ip = ip[:-3]
    groups.insert(0, ip)
    out = NB.join(groups)
    if fp:
        out += "," + fp
    if neg and float(s) != 0:
        out = MINUS + out
    elif plus and float(s) != 0:
        out = "+" + out
    return out


def mln(x, d=1, plus=False):
    return num(x, d, plus) + NB + "млн" + NB + "₽"


def pct(x, d=1, plus=False):
    return "—" if x is None else num(x * 100, d, plus) + NB + "%"


def rub(x, d=0, plus=False):
    return num(x, d, plus) + NB + "₽"


def pp(x, d=1, plus=False):
    return num(x * 100, d, plus) + NB + "п." + NB + "п."


def month_name(m):
    return "%s %d" % (MONTHS_RU[(m - 1) % 12], 2027 + (m - 1) // 12)


def payback(m):
    return "за пределами 60 месяцев" if m is None else "месяц %d (%s)" % (m, month_name(m))


def simple_pb(m):
    return "простая — " + payback(m)


def disc_pb(m):
    return "дисконтированная — " + payback(m)


def payback_short(m):
    return "более 60" if m is None else "%d" % m


def gm(m):
    """Месяц гейта: за горизонтом 60 месяцев — словами."""
    return "вне горизонта" if m is None or m > 60 else str(m)


def typo(s):
    """Типографика для текстов допущений: неразрывные пробелы."""
    if not s:
        return ""
    s = s.replace(" ", NB)
    s = s.replace("№ ", "№" + NB)
    for _ in range(3):
        s = re.sub(r"(\d) (\d{3})(?!\d)", r"\1" + NB + r"\2", s)
    s = re.sub(r"(\d) (%|₽)", r"\1" + NB + r"\2", s)
    s = re.sub(r"(тыс\.|млн|млрд|трлн) (₽|чел\.)", r"\1" + NB + r"\2", s)
    s = re.sub(r"(\d) (тыс\.|млн|млрд|трлн|мес\.|дн\.|п\. п\.|раз)", r"\1" + NB + r"\2", s)
    s = s.replace("п. п.", "п." + NB + "п.")
    s = s.replace("|", "/")
    return s


def fmt_value(v, fmt):
    if v is None:
        return "—"
    if isinstance(v, str):
        return v
    if fmt.endswith("%"):
        dec = fmt.split(".")[1].count("0") if "." in fmt else 0
        return pct(v, dec)
    dec = fmt.split(".")[1].count("0") if "." in fmt else 0
    return num(v, dec)


def table(head, rows):
    out = ["| " + " | ".join(head) + " |", "| " + " | ".join("---" for _ in head) + " |"]
    for r in rows:
        out.append("| " + " | ".join(r) + " |")
    return "\n".join(out)


def bold(s):
    return "**" + s + "**"


def dlt(x, d=1):
    if x is None:
        return "—"
    return num(x, d, plus=True) if round(x, d) != 0 else num(0.0, d)


def plural(n, one, few, many):
    """Форма слова после числа: 1 выдачу, 3 выдачи, 5 выдач."""
    n = abs(int(round(n)))
    if n % 10 == 1 and n % 100 != 11:
        return one
    if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14:
        return few
    return many


def months(n):
    return num(n, 0) + " " + plural(n, "месяц", "месяца", "месяцев")


def issues(n):
    return num(n, 0) + " " + plural(n, "выдачу", "выдачи", "выдач")


def lower_first(s):
    """Первая буква названия — строчная, кроме аббревиатур (FTP, MAU, NPV: две заглавные подряд)."""
    if len(s) > 1 and s[0].isupper() and s[1].isupper():
        return s
    return s[0].lower() + s[1:]


class Ctx:
    """Короткие обращения к данным JSON."""

    def __init__(self, data):
        self.data = data
        self.S = data["scenarios"]
        self.b = self.S["base"]
        self.meta = data["meta"]
        self.sm = data["summary"]
        self.sn = data["sensitivity"]
        self.be = self.sn["break_even"]
        self.st = self.sn["stress_npv_mln_rub"]
        self.fr = self.sn["full_recalc"]
        self.L = data["leader_scale"]
        self.BA = data["before_after"]
        self.G = data["gate"]
        self.G2 = data["gate2"]
        self.PW = data["power"]
        self.MI = data["metrics_inputs"]
        self.A = {a["key"]: a for a in data["assumptions"]}
        self.SRC = {s["key"]: s for s in data["sources"]}
        self.CH = {sc: self.S[sc]["scenario_channel"] for sc in SCEN}
        self.U = {sc: self.S[sc]["unit_economics_2029_rub_per_active_user"] for sc in SCEN}
        self.Pl = {sc: self.S[sc]["pilot"] for sc in SCEN}
        self.LV = {x["key"]: x for x in data["levers"]}
        self.TOR = {x["parameter"]: x for x in self.sn["tornado"]}

    def av(self, key, sc="base"):
        return self.A[key]["values"][sc]

    def code(self, key):
        return self.A[key]["code"]


def headline_rows(c):
    """Пять строк первого экрана — общие для finmodel.md и finmodel-brief.md; в строке — одна база."""
    b, G, U = c.b, c.G, c.U["base"]
    thr = G["thresholds"]["decision"]
    pess_gate, opt_gate = G["pilot_price_pess_opt_mln_rub"]
    return [
        ["NPV после налога, ставка " + pct(c.meta["discount_rate"], 1),
         "за 3 года (2027–2029) — " + bold(mln(b["npv_3y_mln_rub"])) + "; за 5 лет — "
         + bold(mln(b["npv_5y_mln_rub"], plus=True))],
        ["Окупаемость",
         bold(simple_pb(b["payback_month"])) + "; " + disc_pb(b["discounted_payback_month"])],
        ["Цена пилота, до налога",
         bold(mln(G["pilot_price_mln_rub"])) + " — затраты на MVP и пилот, если остановиться на гейте 1 в месяце "
         + str(b["pilot"]["gate_month"]) + "; в пессимистичном сценарии — " + mln(pess_gate) + ", в оптимистичном — "
         + mln(opt_gate)],
        ["Правило гейта 1",
         "раскатываем календарь без кредита, если активных пользователей во всей тестовой группе к концу пилота не "
         "меньше " + bold(pct(thr["active_users_share_of_test_group"], 2)) + " (в базе — "
         + pct(G["base_values"]["active_users_share_of_test_group"], 2) + "): подключение u не ниже "
         + pct(thr["u"], 1) + " при активности " + pct(G["base_values"]["active_share"], 0) + " или активность не ниже "
         + pct(thr["active_share"], 1) + " при u = " + pct(G["base_values"]["u"], 0) + ". В базе NPV вперёд от гейта "
         "за 3 года от начала раскатки — " + mln(G["forward_npv_mln_rub"]["base"]["decision"], plus=True)],
        ["Юнит-экономика 2029 года, до налога",
         "на активного пользователя в год: доход и экономия " + rub(U["revenue_total"], 1) + ", маржинальный доход "
         + rub(U["contribution"], 1) + ", прибыль " + bold(rub(U["profit"], 1)) + "; годовая безубыточность — при "
         "подключении " + pct(U["break_even_connection_share"], 1) + " зарплатных MAU (в базе — "
         + pct(c.av("conn_share"), 0) + ")"],
    ]


def rollout_proof_text(c, obj="их"):
    """Что и с какой мощностью проверяет раскатка — общий текст для md и краткой сводки."""
    sm, av = c.sm, c.av
    p80 = sm["rollout_power80_share_of_revenue_npv_3y"]
    below = sm["rollout_measured_below_power80_share_of_revenue_npv_3y"]
    banks = sm["rollout_bank_models_or_assumption_share_of_revenue_npv_3y"]
    if p80 == 0:
        tail = ("С мощностью 80" + NB + "% и выше раскатка при этих параметрах не проверяет ни один из этих "
                "драйверов: " + pct(below, 1) + " дохода она проверяет с меньшей мощностью, " + pct(banks, 1)
                + " — только через модели банка или оставляет допущением.")
    else:
        tail = ("С мощностью 80" + NB + "% и выше раскатка проверяет " + pct(p80, 1) + " дохода, с меньшей — "
                + pct(below, 1) + ", через модели банка или как допущение — " + pct(banks, 1) + ".")
    return ("Раскатка с постоянной контрольной группой (" + pct(av("holdout"), 0) + " зарплатных клиентов без "
            "календаря первые " + months(av("holdout_months")) + ") проверяет " + obj + " по-разному: удержание (R4) — с "
            "мощностью " + pct(sm["power_retention_rollout"], 0) + " с учётом волн раскатки ("
            + pct(sm["power_retention_holdout20"], 0) + " при группе 20" + NB + "%); удержание от сценариев (R11) — "
            "только вместе с R4 (мощность " + pct(sm["power_retention_with_scenarios"], 0) + ", отдельно — "
            + pct(sm["power_scenario_retention_alone"], 0) + "); потери по кредитным картам (R8) — только через "
            "модель риска банка по опережающим индикаторам; траты по карте (R5) при этих параметрах остаются "
            "допущением (мощность " + pct(sm["power_card_spend"], 0) + "). " + tail)


def card_gate(pc):
    """Гейт 2 карты из расчёта покупки словами: не наступает, пока маржа карты Д30 не больше нуля."""
    if pc["gate_month"] is None and pc["card_margin_rub"] <= 0:
        return "не наступает"
    return gm(pc["gate_month"])


def weak_reviews_text(c, subject="Второй случай"):
    """Мир слабых эффектов после гейта 1: что меняют пересмотры раскатки — общий текст для md и краткой сводки."""
    rv = c.data["reviews"]
    rw = rv["weak_effects"]
    f1, f2 = rw["forward_npv_after_review1_to_60_mln_rub"], rw["forward_npv_after_review2_to_60_mln_rub"]
    t = (subject + " гейт 1 не отсекает, и пересмотры раскатки его почти не сокращают: на первом (месяц "
         + str(rv["review1_month"]) + ") экономического стопа нет")
    if f1 < 0:
        t += " (остановка сберегла бы " + mln(-f1) + " после налога до месяца 60)"
    else:
        t += " (и продолжать выгоднее: NPV вперёд до месяца 60 — " + mln(f1, plus=True) + ")"
    if f2 >= 0:
        t += (", на втором (месяц " + str(rv["review2_month"]) + ") NPV вперёд " + ("положителен" if f2 > 0 else
                                                                                   "равен нулю")
              + " (" + mln(f2, plus=True) + " до месяца 60), и раскатка продолжается.")
    else:
        t += (", на втором (месяц " + str(rv["review2_month"]) + ") NPV вперёд отрицателен (" + mln(f2)
              + " до месяца 60) — раскатка останавливается, но убыток до пересмотра это не возвращает.")
    t += (" Наибольший накопленный убыток до налога — " + mln(rw["max_loss_pre_tax_mln_rub"]) + " (месяц "
          + str(rw["max_loss_month"]) + "), NPV за 5 лет — " + mln(rw["npv_5y_mln_rub"]) + ".")
    return t


# Пояснения к шагам «Было → стало» (по ключу шага в before_after.steps).
STEP_TEXT = {
    "v1": None,
    "import_rule": ("**Уточнение: импорт выписок не увеличивает кредит (версия 24.11.2026).** Импорт выписки "
                    "другого банка больше не увеличивает «мостик» и рассрочку: выписка может только уменьшить или "
                    "убрать кредитное предложение."),
    "v24": ("**Сценарный канал (версия 24.11.2026).** Сценарии «что будет, если…»: драйверы R10–R14 и затраты C7 "
            "(раздел {sec_ch})."),
    "one_savings_rate": (
        "**Одна ставка на один продукт.** Копилка под крупный платёж и перевод из выплаты ведут в один "
        "накопительный счёт, а модель платила по целям максимальную ставку по вкладам {prev_goal_rate}, по "
        "переводам — базовую ставку накопительного счёта. Теперь ставка цели Ф5 = Д11 в каждом сценарии: {sav_b} "
        "в базе и оптимистичном, {sav_p} в пессимистичном; ставка — строка торнадо."),
    "scale_after_gate1": (
        "**Календарь без кредита не ждёт кредитную когорту.** Календарю без кредитных предложений решение "
        "риск-подразделения не нужно: раскатка — через 2 месяца после гейта 1, с месяца {m_scale} вместо 14. "
        "Прежний порядок — строка рычагов в разделе {sec_sens}."),
    "two_gates": (
        "**Два гейта.** Кредит для всех — на гейте 2, когда тестовая группа пилота и случайная кредитная доля "
        "раскатки ({credit_share} активных) наберут нужный объём кредитов и эти кредиты проживут 6 месяцев. До "
        "гейта 2 кредит видит только кредитная доля. На этом шаге когорта ещё общая для «мостика» и рассрочки; "
        "по продуктам — шаг {step_gate2}."),
    "holdout": (
        "**Постоянная контрольная группа на раскатке.** {holdout} зарплатных клиентов первые {hm} раскатки не "
        "видят календарь: по ним измеряем удержание, траты и потери по картам, которые пилот не измерит. Это "
        "цена измерения; какую мощность она даёт — раздел {sec_pilot}.5."),
    "ftp_liabilities": (
        "**FTP пассивов ниже FTP активов.** Остатки накопительного счёта банк засчитывает по FTP пассивов — "
        "ключевая ставка минус {disc} (условно, уточняет казначейство), кредит фондируется по ключевой ставке. "
        "Порог доли новых денег для остатков сценария выплаты — {pay_be_new}."),
    "capital_cost": (
        "**Стоимость капитала под кредиты.** К «мостику», рассрочке и картам добавлен капитал: коэффициент риска "
        "{rw} × норматив {car} × (требуемая доходность до налога − FTP) = {cap_cost} годовых к сумме кредита "
        "(условно, коэффициент даёт риск-подразделение)."),
    "card_interest": (
        "**Проценты по картам, не погашенным по плану, — не доход.** Пока нет данных когорты, Д36 = 0: долг "
        "непогасивших несёт FTP, риск и капитал, а проценты по нему в доход не входят. Маржа карты из расчёта "
        "покупки — {card_margin}; текст, формула и раздел {sec_not} говорят одно и то же."),
    "second_mobile_dev": (
        "**Второй мобильный разработчик.** Календарь живёт в приложении банка на двух платформах: команда MVP и "
        "раскатки — {fte_build}" + NB + "FTE, сопровождения — {fte_steady}" + NB + "FTE."),
    "scenario_cells": (
        "**Сценарии на раскатке — по ячейкам, как в паспорте пилота.** Ячейки «сценарии вкл / выкл» сохраняются "
        "на раскатке поровну ({scen_share_roll} — ячейка «вкл») на срок постоянной контрольной группы ({cells_months}, "
        "до месяца {cells_last}): на них измеряются удержание от сценариев и доля новых денег. Затем остальные "
        "сценарии видят все, а сценарий выплаты выходит на всех, только если доля новых денег не ниже порога "
        "{pay_be_new}; в базе она {pay_new}, поэтому после ячеек остатков сценария выплаты нет. Прежний вариант — "
        "сценарии у всех с начала раскатки — строка рычагов."),
    "gate2_by_product": (
        "**Гейт 2 по каждому продукту.** Риск «мостиков» ничего не говорит о риске рассрочки, поэтому у каждого "
        "продукта своя когорта того же объёма — {cohort_n}: «мостик» набирает её к месяцу {bridge_cohort} (гейт 2 — "
        "месяц {bridge_gate}), рассрочка к крупному платежу вместе с рассрочкой из расчёта покупки — к месяцу "
        "{inst_cohort} (гейт 2 — месяц {inst_gate}). Карта из расчёта покупки — {cards_needed} карт для вывода о "
        "погашении по плану к месяцу {cards_month}, затем 6 месяцев жизни и месяц на решение: когорта готова к "
        "месяцу {card_cohort}. Условие о марже карты — шаг {step_card}."),
    "import_partner": (
        "**Выписки не меняют предложения партнёров.** Предложения партнёров от выписок не зависят и при согласии "
        "клиента: так устроены согласия продукта. Поэтому множитель импорта {imp} теперь применяется только к "
        "накопительным целям (R3), а партнёрские офферы (R6) считаются только по данным банка."),
    "payday_retention": (
        "**Удержание от сценария выплаты — только у тех, кто его видит.** Снижение оттока от сценариев {dchurn_scen} "
        "разделено: доля сценария выплаты {ret_share_code} = {ret_share} — по касаниям в ячейке пилота (показы "
        "карточки выплаты против расчётов покупки, допущение), остальное — от других сценариев. После ячеек "
        "удержание от сценария выплаты сохраняется, только если сценарий выплаты получают все ({pay_on_code}); в базе "
        "— нет."),
    "card_gate_margin": (
        "**Карта для всех — только при марже больше нуля.** Условие гейта 2 «вклад портфеля больше нуля» теперь "
        "проверяется и у карты из расчёта покупки: при марже {card_margin_code} = {card_margin} гейт 2 карты не "
        "наступает ({m_card_code} — за горизонтом), и карту видит только кредитная доля раскатки."),
    "after_tax": (
        "**Смена базы: NPV после налога.** Ставка {disc_rate} — рентабельность капитала после налога, поэтому "
        "дисконтируем поток после налога на прибыль {tax} (ст. 284 НК РФ): убыток проекта в первые годы уменьшает "
        "налог банка по другим операциям. Это пересчёт в другую базу, а не эффект уточнений: после налога и "
        "убыток, и прибыль меньше на четверть, поэтому NPV за 3 года растёт, а NPV за 5 лет снижается. P&L, ROI "
        "и цена пилота — по-прежнему до налога."),
}


def render(data):
    c = Ctx(data)
    S, b, meta, sn, be, st, L, BA, G = c.S, c.b, c.meta, c.sn, c.be, c.st, c.L, c.BA, c.G
    A, CH, U, Pl, TOR, sm, fr = c.A, c.CH, c.U, c.Pl, c.TOR, c.sm, c.fr
    av, code = c.av, c.code
    disc = meta["discount_rate"]
    conn0 = av("conn_share")
    g2b = c.G2["base"]
    pw = c.PW["base"]
    out = []
    w = out.append

    # ------------------------------------------------------------ первый экран
    w("# Финансовая модель Финкалендаря")
    w("")
    w("Взгляд банка, в приложении которого работает календарь. MVP v3 · ноябрь 2026 · команда проекта. "
      "Источники проверены 22–24 ноября 2026, дата проверки — у каждого источника в разделе " + str(SEC_SRC)
      + ". Формулы — в книге Excel finmodel.xlsx, все числа отчёта — в finmodel-data.json; книга, данные и этот "
      "текст сверены пересчётом.")
    w("")
    w("Результаты модели условные: они считаются на допущениях, и у каждого допущения в разделе "
      + str(SEC_ASSUME) + " указан статус — источник, допущение команды, гипотеза пилота или гипотеза раскатки.")
    w("")
    w("## Главное")
    w("")
    w("Базовый сценарий, банк из топ-10: " + num(av("mau"), 0) + NB + "млн MAU онлайн-банка, из них "
      + num(av("salary_mau"), 2) + NB + "млн — зарплатные клиенты (оценка рынка, сценарий 2). NPV — денежный "
      "поток после налога на прибыль " + pct(meta["tax_rate"], 0) + " по ставке " + pct(disc, 1) + "; P&L, ROI и "
      "цена пилота — до налога.")
    w("")
    w(table(["Показатель", "Значение"], headline_rows(c)))
    w("")
    w("Что важно знать:")
    w("")
    w("- **Пилот проверяет вход в воронку, а не главные эффекты.** Пилот на " + num(Pl["base"]["test_group"], 0)
      + " + " + num(Pl["base"]["clients"] - Pl["base"]["test_group"], 0) + " клиентов измеряет подключение, "
      "активность, конверсии сценариев, кредитные конверсии и ранний риск. Удержание зарплатных клиентов, траты по "
      "карте и потери по кредитным картам — " + pct(sm["rollout_drivers_share_of_revenue_npv_3y"], 1) + " дохода "
      "за 3 года — он не измерит. " + rollout_proof_text(c) + " Без R5 и R8 NPV за 3 года — "
      + mln(sm["npv_without_interchange_and_losses_3y_mln_rub"]) + ", за 5 лет — "
      + mln(sm["npv_without_interchange_and_losses_5y_mln_rub"]) + "; только на драйверах, которые измеряет пилот, — "
      + mln(sm["npv_pilot_measured_only_3y_mln_rub"]) + " и " + mln(sm["npv_pilot_measured_only_5y_mln_rub"]) + ".")
    wk = fr["weak_effects"]
    w("- **Плохой исход — два разных случая.** Подключение и активность ниже порога — стоп на гейте 1 и потеря "
      + mln(G["pilot_price_mln_rub"]) + " до налога (" + mln(G["pilot_price_pess_opt_mln_rub"][0]) + " в "
      "пессимистичном сценарии). Подключение в норме, а эффекты слабые — гейт 1 пройден. " + weak_reviews_text(c)
      + " Это риск, который банк принимает на гейте 1; до раскатки его масштаб уточняют уровни банка (раздел "
      + str(SEC_PILOT) + ".7: отток, маржа клиента, держатели карт), сам эффект до раскатки не измерить (раздел "
      + str(SEC_PILOT) + ".2).")
    w("- **Окупаемость за 5 лет зависит от цены денег на накопительном счёте и от числа пользователей "
      "приложения.** При ставке " + pct(av("sav_rate", "pess"), 2) + " (средняя максимальная с надбавками) вместо "
      + pct(av("sav_rate"), 2) + " NPV за 3 года — " + mln(sm["savings_rate_high_npv_3y_mln_rub"]) + ", за 5 лет — "
      + mln(sm["savings_rate_high_npv_5y_mln_rub"], plus=True) + ". " + num(av("mau"), 0) + NB + "млн в источнике — "
      "пользователи онлайн-банка без указания канала, а календарь работает в мобильном приложении: NPV за 5 лет "
      "обнуляется при " + num(sm["mau_app_npv5_zero_mln"], 1) + NB + "млн пользователей приложения ("
      + pct(sm["mau_app_npv5_zero_share"], 1) + " от " + num(av("mau"), 0) + NB + "млн). Ставку для клиентов "
      "календаря, FTP пассивов и MAU приложения даёт банк до пилота (раздел " + str(SEC_PILOT) + ".7).")
    w("- **Кредит — не источник окупаемости.** «Мостик», рассрочка и кредитные варианты расчёта покупки — "
      + pct(sm["credit_share_of_revenue_npv_3y"], 1) + " дохода за 3 года; чтобы кредит один окупил проект, "
      "конверсия в «мостик» и рассрочку должна вырасти в " + num(sm["credit_conversion_multiplier_to_pay_back_alone"], 1)
      + " раза. Рост кредитных выдач — не условие успеха пилота. Кредит для всех включается на гейте 2 — по каждому "
      "продукту отдельно, когда его когорта наберёт " + issues(g2b["cohort_needed"]) + ", проживёт 6 месяцев и "
      "вклад портфеля будет больше нуля: «мостик» — в месяце " + gm(g2b["bridge"]["gate_month"]) + ", рассрочка — в "
      "месяце " + gm(g2b["installment"]["gate_month"]) + ". Карта из расчёта покупки для всех "
      + ("не включается: её маржа " + code("card_margin") + " (" + rub(g2b["purchase_card"]["card_margin_rub"], 0)
         + " на карту) не больше нуля." if card_gate(g2b["purchase_card"]) == "не наступает" else
         "— в месяце " + gm(g2b["purchase_card"]["gate_month"]) + "."))
    w("- **Банк-лидер — только вместе с запасом.** При тех же допущениях и более дорогих затратах — ИТ банка × "
      + num(av("leader_it_mult"), 1) + ", постоянная инфраструктура × " + num(av("leader_infra_mult"), 2)
      + " — NPV за 3 года — " + mln(L["npv_3y_mln_rub"], plus=True) + ", за 5 лет — "
      + mln(L["npv_5y_mln_rub"], plus=True) + "; NPV за 3 года обнуляется при росте всех затрат на "
      + pct(L["cost_margin_3y"], 0) + ".")
    cv = b["client_value_rub_per_active_user_year"]
    w("- **Ценность для клиента — " + rub(cv["net"]) + " в год на активного пользователя.** Главное — не взятый "
      "заём до зарплаты: нехватку видно заранее, а заём МФО на " + rub(av("bridge_amt")) + " на "
      + num(av("bridge_days"), 0) + NB + "дней обошёлся бы в " + rub(av("mfo_cost")) + " (раздел "
      + str(SEC_CLIENT) + ").")
    w("")

    # ------------------------------------------------------------ было → стало
    w("### Было → стало")
    w("")
    steps = BA["steps"]
    eff = [s for s in steps if s.get("step") and not s["base_change"]]
    base_ch = [s for s in steps if s.get("base_change")]
    last_eff = eff[-1]["step"]
    w("Базовый сценарий. Каждая строка — модель со всеми изменениями до неё включительно. Первые три строки — "
      "история версий: 22.11.2026, уточнение об импорте выписок и сценарный канал (версия 24.11.2026); дальше — "
      "уточнения к версии 24.11.2026 по одному. До шага " + str(base_ch[0]["step"]) + " NPV — поток до налога по "
      "ставке " + pct(disc, 1) + ", как в прошлых версиях; шаг " + str(base_ch[0]["step"]) + " — смена базы: поток "
      "после налога (× 0,75), а не эффект уточнений, поэтому в сумму эффектов он не входит. Окупаемость — "
      "простая.")
    w("")
    rows = []
    for s in steps:
        rows.append([str(s["step"]) if s.get("step") else "—", typo(s["label"]), num(s["npv_3y_mln_rub"], 1),
                     dlt(s.get("delta_npv_3y_mln_rub")), num(s["npv_5y_mln_rub"], 1),
                     dlt(s.get("delta_npv_5y_mln_rub")), payback_short(s["payback_month"]),
                     num(s["loss_if_stopped_at_gate_mln_rub"], 1)])
    last = steps[-1]
    rows[-1] = [bold(x) if i in (2, 4, 6) else x for i, x in enumerate(rows[-1])]
    w(table(["Шаг", "Что изменили", "NPV за 3 года, млн" + NB + "₽", "Δ", "NPV за 5 лет, млн" + NB + "₽", "Δ",
             "Простая окупаемость, месяц", "Цена пилота, млн" + NB + "₽"], rows))
    w("")
    rd, rda, pat, npt = BA["round_delta"], BA["round_delta_after_tax"], BA["previous_after_tax"], BA["now_pre_tax"]
    v24 = [s for s in steps if s["key"] == "v24"][0]
    w("Итог уточнений к версии 24.11.2026 — в одной базе:")
    w("")
    w("- до налога по ставке " + pct(disc, 1) + " в обеих версиях: NPV за 3 года " + mln(v24["npv_3y_mln_rub"])
      + " → " + mln(npt["npv_3y_mln_rub"]) + " (" + dlt(rd["npv_3y_mln_rub"]) + "), за 5 лет "
      + mln(v24["npv_5y_mln_rub"]) + " → " + mln(npt["npv_5y_mln_rub"], plus=True) + " ("
      + dlt(rd["npv_5y_mln_rub"]) + "); это сумма эффектов шагов 1–" + str(last_eff) + ";")
    w("- после налога в обеих версиях: NPV за 3 года " + mln(pat["npv_3y_mln_rub"]) + " → "
      + mln(last["npv_3y_mln_rub"]) + " (" + dlt(rda["npv_3y_mln_rub"]) + "), за 5 лет " + mln(pat["npv_5y_mln_rub"])
      + " → " + mln(last["npv_5y_mln_rub"], plus=True) + " (" + dlt(rda["npv_5y_mln_rub"]) + ");")
    w("- простая окупаемость от налога не зависит: месяц " + payback_short(v24["payback_month"]) + " → "
      + payback_short(last["payback_month"]) + ".")
    w("")
    fmt = dict(
        sec_ch=SEC_CHANNEL, sec_sens=SEC_SENS, sec_not=SEC_NOT, sec_pilot=SEC_PILOT,
        prev_goal_rate=pct(BA["previous_goal_rate"], 3),
        sav_b=pct(av("sav_rate"), 2), sav_p=pct(av("sav_rate", "pess"), 2),
        m_scale=str(b["pilot"]["scale_start_month"]), credit_share=pct(av("credit_share"), 0),
        step_gate2=str([s for s in steps if s["key"] == "gate2_by_product"][0]["step"]),
        holdout=pct(av("holdout"), 0), hm=months(av("holdout_months")),
        disc=pp(av("ftp_liab_disc"), 0), pay_be_new=pct(av("pay_be_new"), 1), pay_new=pct(av("pay_new"), 0),
        rw=num(av("rw"), 1), car=pct(av("car"), 0), cap_cost=pct(av("cap_cost"), 2),
        card_margin=rub(av("card_margin"), 0), fte_build=num(av("fte_build"), 1), fte_steady=num(av("fte_steady"), 1),
        disc_rate=pct(disc, 1), tax=pct(meta["tax_rate"], 0),
        scen_share_roll=pct(av("scen_share_roll"), 0), cells_months=months(av("scen_cell_months")),
        cells_last=str(b["pilot"]["scenario_cells_last_month"]),
        cohort_n=issues(g2b["cohort_needed"]), bridge_cohort=gm(g2b["bridge"]["cohort_month"]),
        bridge_gate=gm(g2b["bridge"]["gate_month"]), inst_cohort=gm(g2b["installment"]["cohort_month"]),
        inst_gate=gm(g2b["installment"]["gate_month"]), cards_needed=num(g2b["purchase_card"]["cards_needed"], 0),
        cards_month=gm(g2b["purchase_card"]["cards_month"]), card_cohort=gm(g2b["purchase_card"]["cohort_ready_month"]),
        step_card=str([s for s in steps if s["key"] == "card_gate_margin"][0]["step"]), imp=code("imp_mult"),
        dchurn_scen=code("dchurn_scen"), ret_share_code=code("ret_pay_share"), ret_share=pct(av("ret_pay_share"), 1),
        pay_on_code=code("pay_on"), card_margin_code=code("card_margin"), m_card_code=code("m_monet_card"))
    for s in steps:
        t = STEP_TEXT.get(s["key"])
        if not t:
            continue
        t = t.format(**fmt)
        if s.get("step"):
            t = "**Шаг %d. " % s["step"] + t[2:]
        if s.get("base_change"):
            line = "- " + t + " Пересчёт меняет NPV за 3 года на " + dlt(s["delta_npv_3y_mln_rub"]) + NB + "млн" + NB
            line += "₽, за 5 лет — на " + dlt(s["delta_npv_5y_mln_rub"]) + NB + "млн" + NB + "₽"
        else:
            line = "- " + t + " NPV за 3 года " + dlt(s["delta_npv_3y_mln_rub"]) + NB + "млн" + NB + "₽, за "
            line += "5 лет " + dlt(s["delta_npv_5y_mln_rub"]) + NB + "млн" + NB + "₽"
        if s.get("delta_payback"):
            line += ", простая окупаемость — месяц " + payback_short(s["payback_month"]) + " (" + dlt(
                s["delta_payback"], 0) + ")"
        elif "delta_payback" in s:
            line += ", простая окупаемость не меняется — месяц " + payback_short(s["payback_month"])
        w(line + ".")
    w("")
    o = BA["other"]
    w("Уточнения, которые меняют другие сценарии, банк-лидера и пилот:")
    w("")

    def pb(m):
        return "более 60" if m is None else str(m)

    def orow(name, key, d=1):
        x = o[key]
        return [name, num(x["v24"], d), num(x["v24_same_basis"], d),
                "—" if x["without"] is None else num(x["without"], d), bold(num(x["now"], d))]

    w(table(["Показатель", "Версия 24.11.2026", "Версия 24.11.2026 в базе этой модели", "Без этого уточнения",
             "Сейчас"], [
        orow("Пессимистичный сценарий: цена пилота, млн" + NB + "₽", "pess_gate"),
        orow("Пессимистичный сценарий: NPV за 3 года, млн" + NB + "₽", "pess_npv"),
        orow("Пессимистичный сценарий: NPV за 5 лет, млн" + NB + "₽", "pess_npv_5y"),
        ["Пессимистичный сценарий: простая окупаемость, месяц", pb(o["pess_payback"]["v24"]),
         pb(o["pess_payback"]["v24"]), pb(o["pess_payback"]["without"]), bold(pb(o["pess_payback"]["now"]))],
        orow("Банк-лидер: NPV за 3 года, млн" + NB + "₽", "leader_npv"),
        orow("Банк-лидер: NPV за 5 лет, млн" + NB + "₽", "leader_npv_5y"),
        ["Банк-лидер: простая окупаемость, месяц", pb(o["leader_payback"]["v24"]), pb(o["leader_payback"]["v24"]),
         pb(o["leader_payback"]["without"]), bold(pb(o["leader_payback"]["now"]))],
        orow("Ячейка «сценарии вкл»: показов карточки «можно отложить» за пилот", "cell_shows", 0),
        orow("Ячейка «сценарии вкл»: переводов на накопительный счёт за пилот", "cell_transfers", 0),
    ]))
    w("")
    w("В столбце «Версия 24.11.2026» NPV — до налога, как в той версии; в остальных столбцах — после налога. Цена "
      "пилота — до налога и без дисконта во всех столбцах; окупаемость от налога не зависит. Строки пессимистичного "
      "сценария меняет уточнение сроков, строки банка-лидера — уточнение его затрат, строки ячейки — уточнение "
      "экспозиции.")
    w("")
    w("- **Сроки пессимистичного сценария.** Доступ к песочнице и ИБ-допуск задерживают и пилот: старт — месяц "
      + str(Pl["pess"]["start_month"]) + ", гейт 1 — " + str(Pl["pess"]["gate_month"]) + ", раскатка — "
      + str(Pl["pess"]["scale_start_month"]) + ". Команда уже набрана и ждёт — затраты месяцев ожидания в модели есть. "
      "Подготовка пилота — 4 недели, как в паспорте пилота. «Без этого уточнения» — все остальные уточнения на "
      "месте, старт пилота — месяц " + str(Pl["base"]["start_month"]) + ", гейт 1 — " + str(Pl["base"]["start_month"] + 3)
      + ", раскатка — " + str(Pl["base"]["start_month"] + 3 + 6) + " (гейт 1 + 6, как в пессимистичном сценарии).")
    w("- **Затраты банка-лидера.** У банка-лидера втрое больше зарплатных клиентов и сложнее ландшафт: ИТ банка × "
      + num(av("leader_it_mult"), 1) + " (" + code("leader_it_mult") + ") и постоянная инфраструктура × "
      + num(av("leader_infra_mult"), 2) + " (" + code("leader_infra_mult") + ", пропорционально MAU) — условно. "
      "Запас по затратам — " + pct(L["cost_margin_3y"], 0) + " для NPV за 3 года и " + pct(L["cost_margin_5y"], 0)
      + " для NPV за 5 лет.")
    cell = Pl["base"]["scenario_cell"]
    w("- **Экспозиция ячейки сценариев.** 70 дней основной фазы и половина 14 дней разгона, ≈ "
      + num(cell["exposure_months"], 2) + NB + "мес. вместо 3. Меняет только объёмы ячейки за пилот; NPV и "
      "окупаемость — нет.")
    w("- **Правило решения на гейте 1.** Решение — по NPV вперёд от гейта на горизонте 3 года от начала раскатки, "
      "с порогами подключения и активности формулами книги (раздел " + str(SEC_PILOT) + "). Это правило решения: "
      "NPV и окупаемость не меняет.")
    w("- **Уровни банка.** Отток, маржа зарплатного клиента, доля и долг держателей карт и стоимость риска — "
      "уровни банка: они в запросе данных до пилота (раздел " + str(SEC_PILOT) + ".7). Пока их нет, база не "
      "меняется, а нижнюю границу показывает стресс: без R4 NPV за 3 года — " + mln(st["without_retention"]["npv_3y"])
      + ", без R8 — " + mln(st["without_credit_card_loss_savings"]["npv_3y"]) + ", без обоих — "
      + mln(st["without_retention_and_losses"]["npv_3y"]) + ", за 5 лет — "
      + mln(st["without_retention_and_losses"]["npv_5y"]) + " (раздел " + str(SEC_SENS) + "). Базу на нижние "
      "границы не сдвигаем: у оттока (" + code("churn") + ") и доли держателей карт (" + code("share_loan")
      + ") диапазонов нет; у стоимости риска (" + code("cor") + ") направление неоднозначно — меньшая ставка "
      "уменьшает R8, но улучшает кредит; нижняя граница маржи клиента (" + code("client_margin") + ") — строка "
      "торнадо: NPV за 3 года — " + mln(TOR["client_margin"]["npv_3y_mln_rub"]["pess"]) + ". Базу пересчитаем по "
      "данным банка до пилота.")
    w("- **Подписи окупаемости.** Окупаемость везде подписана как простая; дисконтированная (поток после налога) — "
      "отдельной строкой: в базе — " + payback(b["discounted_payback_month"]) + ". Подписи NPV и окупаемость не "
      "меняют.")
    w("- **Порог гейта — по u.** u — доля подключивших во всей тестовой группе к концу пилота; Б4 = u × "
      + code("conn_bridge") + " (" + code("conn_bridge") + " = " + num(av("conn_bridge"), 1) + ": рост подключения "
      "за первый год раскатки в модель не закладываем). A1 — доля подключивших среди увидевших приглашение — "
      "диагностика воронки, не порог. NPV и окупаемость не меняет.")
    w("- **Краткая страница.** «Финансовая модель — кратко» (finmodel-brief.md) собрана из тех же данных, что и "
      "этот текст; числа модели не меняет.")
    w("")

    # ------------------------------------------------------------ 1. Структура
    w("## %d. Как устроена модель" % SEC_MODEL)
    w("")
    w("- **Взгляд и горизонт.** Банк, в приложении которого работает календарь. Помесячный расчёт с января 2027: "
      "P&L, ROI и NPV — за 36 месяцев, срок окупаемости ищем на 60 месяцах (годы 4–5 — продление тех же "
      "допущений, без новых). Без остаточной стоимости после 3-го года.")
    w("- **Налог и дисконтирование.** NPV — поток после налога на прибыль " + pct(meta["tax_rate"], 0)
      + " (ст. 284 НК РФ) с налоговым щитом: убыток проекта уменьшает налог банка по другим операциям. Ставка "
      + pct(disc, 1) + " годовых — рентабельность капитала банковского сектора в сентябре 2026 года (Банк России), "
      "показатель после налога; равенство требуемой доходности проекта и рентабельности сектора — допущение, "
      "требуемую доходность задаёт финансовая служба банка. Помесячно — (1 + ставка)^(1/12) − 1. P&L, ROI, "
      "накопленный поток и цена пилота — до налога; простая окупаемость от налога не зависит. NPV до налога модель "
      "не публикует: справочное значение по ставке после налога вводило бы в заблуждение; оно есть только в "
      "истории версий «Было → стало».")
    w("- **Ключевая ставка.** " + pct(av("key_rate"), 0) + " на всём горизонте модели — допущение: при её изменении "
      "FTP, ставки кредитов и накопительного счёта и маржа зарплатного клиента двигаются вместе, а траекторию ставки "
      "модель не прогнозирует.")
    w("- **Охват.** Зарплатные MAU × доля, которой доступен календарь (тестовая группа пилота, затем раскатка "
      "волнами за вычетом постоянной контрольной группы " + code("holdout") + ") × доля подключивших × доля "
      "активных. MAU в источнике — пользователи онлайн-банка без указания канала; доля мобильного приложения — "
      "допущение, проверка вниз — в разделе " + str(SEC_SENS) + ". Пилот: " + num(b["pilot"]["clients"], 0)
      + " клиентов, тест и контроль поровну; внутри теста — ячейки «сценарии вкл» и «сценарии выкл» поровну. В "
      "пилоте подключение — u, доля подключивших во всей тестовой группе к концу пилота.")
    w("- **Сроки базового сценария.** MVP на данных банка — месяцы 1–" + str(b["pilot"]["start_month"] - 1)
      + "; пилот — 12 недель с месяца " + str(b["pilot"]["start_month"]) + "; гейт 1 — месяц "
      + str(b["pilot"]["gate_month"]) + "; раскатка календаря без кредита на всех зарплатных клиентов — с месяца "
      + str(b["pilot"]["scale_start_month"]) + " за " + num(av("ramp"), 0) + " месяцев; партнёрские офферы — с месяца "
      + str(b["pilot"]["partner_offers_month"]) + ", после договоров; пересмотры раскатки — месяцы "
      + str(b["pilot"]["review1_month"]) + " и " + str(b["pilot"]["review2_month"]) + "; гейт 2, кредит для всех: "
      "«мостик» — месяц " + gm(b["pilot"]["bridge_for_all_month"]) + ", рассрочка — "
      + gm(b["pilot"]["installment_for_all_month"]) + ", карта из расчёта покупки — "
      + ("не наступает, пока её маржа " + code("card_margin") + " не больше нуля (раздел " + str(SEC_PILOT) + ".3)"
         if card_gate(g2b["purchase_card"]) == "не наступает" else gm(b["pilot"]["purchase_card_for_all_month"]))
      + ".")
    w("- **Два гейта.** Гейт 1 решает судьбу календаря без кредита: правило — по NPV вперёд от гейта (раздел "
      + str(SEC_PILOT) + "). До гейта 2 кредитные предложения при нехватке и крупном платеже видят тестовая группа "
      "пилота и случайная кредитная доля раскатки — " + pct(av("credit_share"), 0) + " активных пользователей; "
      "остальные — только бесплатные варианты. Гейт 2 — по каждому продукту отдельно: когда его когорта наберёт "
      + issues(g2b["cohort_needed"]) + " (для карты из расчёта покупки — " + num(av("cohort_cards"), 0) + " карт), "
      "эти кредиты проживут 6 месяцев и вклад портфеля будет больше нуля"
      + ("; у карты из расчёта покупки по входам модели он отрицателен, поэтому её гейт 2 не наступает."
         if card_gate(g2b["purchase_card"]) == "не наступает" else "."))
    w("- **Постоянная контрольная группа.** " + pct(av("holdout"), 0) + " зарплатных клиентов первые "
      + months(av("holdout_months")) + " раскатки календарь не видят: по ним измеряем удержание, траты по "
      "карте и потери по кредитным картам — с той мощностью, которую даёт группа такого размера (раздел "
      + str(SEC_PILOT) + ".5). Потом календарь получают и они.")
    w("- **Инкрементальность.** Каждый драйвер — разница «тест − контроль», а не доход отдельного оффера. Кредит — "
      "за вычетом FTP активов (≈ ключевая ставка), стоимости риска, капитала (" + code("cap_cost") + " = "
      + pct(av("cap_cost"), 2) + " годовых к сумме кредита) и каннибализации K = 1 − ΔП / П_кал (в базе K = "
      + num(av("cannib"), 1) + "). Остатки — по FTP пассивов (" + pct(av("ftp_liab"), 0) + ") и с учётом того, что "
      "часть денег просто переложена с карты.")
    w("- **Сценарии отдельно от календаря.** Драйверы R1–R9 — эффект календаря без сценариев: ячейка «сценарии "
      "выкл» против контроля. Сценарный канал R10–R14 — разница «вкл − выкл». На раскатке ячейки сохраняются "
      "поровну " + months(av("scen_cell_months")) + " (до месяца " + str(b["pilot"]["scenario_cells_last_month"])
      + "), затем остальные сценарии видят все, а сценарий выплаты — только если доля новых денег не ниже порога "
      + code("pay_be_new") + "; удержание от сценария выплаты после ячеек сохраняется, только если сценарий выплаты "
      "получают все (" + code("pay_on") + "). Так эффект сценариев не прибавляется к разнице «тест − контроль» "
      "второй раз (раздел " + str(SEC_CHANNEL) + ").")
    w("- **Без двойного счёта внутри календаря.** Удержание (R4) — только базовая маржа удержанного зарплатного "
      "клиента: кредит, остатки и траты этого клиента уже посчитаны в своих драйверах. Раннее взыскание (R7) — "
      "операционные затраты, потери по кредитным картам (R8) — ожидаемые потери портфеля: это разные статьи. "
      "Кредитная маржа (R1, R2) считается после стоимости риска, поэтому в R8 рассрочки и «мостики» из "
      "календаря не входят.")
    w("- **Возможности MVP v3.** Категории трат по MCC из данных банка персонализируют кешбэк и партнёрские "
      "офферы. Импорт выписки другого банка уточняет прогноз и момент накопительных предложений: множитель "
      "накопительных целей " + code("imp_mult") + " применяется только к R3. К кредиту и сценариям множитель не "
      "применяется (" + IMPORT_RULE + "), к предложениям партнёров — тоже: они от выписок не зависят и при "
      "согласии клиента. Данные выписок не влияют на кредитные решения без отдельного согласия клиента — дохода "
      "от скоринга по выпискам в модели нет.")
    w("")
    w(table(["Код", "Драйвер ценности для банка", "Как считаем"], [
        ["R1", "Кредит: «мостик» до выплаты", "активные с кредитными предложениями × предодобрение × прогноз нехватки × конверсия × (сумма × (спред − капитал) × срок − ожидаемые потери) × (1 − K)"],
        ["R2", "Кредит: рассрочка крупного платежа", "активные с кредитными предложениями, крупным платежом и предодобрением × конверсия × переплата × (спред − стоимость риска − капитал) / ставка × (1 − K)"],
        ["R3", "Накопительные цели", "остатки целей × (доля новых денег × (FTP пассивов − ставка счёта) − доля переложенных × ставка счёта) × множитель импорта выписок В3"],
        ["R4", "Удержание зарплатных клиентов", "накопленные удержанные клиенты × маржа зарплатного клиента; удержанные уходят дальше с обычным оттоком"],
        ["R5", "Траты по карте банка", "активные × траты × прирост (календарь + кешбэк по MCC) × (межбанковское вознаграждение − кешбэк); только с раскатки"],
        ["R6", "Партнёрские офферы", "показы × CTR × множитель MCC × оформления × вознаграждение × доля новых; только после договоров"],
        ["R7–R9", "Экономия", "раннее взыскание, ожидаемые потери по кредитным картам, обращения в контакт-центр — у активных пользователей"],
        ["R10", "Сценарий выплаты: остатки на накопительных счетах", "активные со сценарием выплаты (ячейка «вкл»; после ячеек — все, только если доля новых денег не ниже порога) × прирост остатков × (доля новых денег × (FTP пассивов − ставка карты) − (ставка счёта − ставка карты))"],
        ["R11", "Сценарии: удержание", "накопленные удержанные сценариями клиенты × маржа зарплатного клиента; снижение оттока «вкл − выкл»: часть Д40 — от сценария выплаты (после ячеек — только если его получают все), остальное — от других сценариев"],
        ["R12", "Расчёт покупки: кредитная карта", "выдачи × (интерчейндж с покупки − FTP и капитал на льготный период − FTP, риск и капитал на долг, не погашенный по плану − выпуск) × (1 − K); проценты по этому долгу — не доход (Д36 = 0)"],
        ["R13", "Расчёт покупки: рассрочка", "выдачи × маржа рассрочки на сумму покупки (после FTP, риска и капитала) × (1 − K)"],
        ["R14", "Скоринг по признакам календаря", "снижение ожидаемых потерь × ожидаемые потери по новым кредитам календаря и сценариев с гейта 2; в базе — 0"],
    ]))
    w("")
    w("Затраты: команда продукта (FTE × полная стоимость с взносами и накладными; в команде MVP — "
      + num(av("fte_build"), 1) + NB + "FTE, в том числе два мобильных разработчика), ИТ банка на интеграциях, "
      "инфраструктура в контуре банка (постоянная и на подключённого клиента), поддержка, юридическая и "
      "ИБ-проверка, маркетинг в приложении. Сценарный канал (C7): " + num(av("it_scen"), 1) + NB + "FTE ИТ банка "
      "на интеграции до пилота, " + num(av("fte_scen"), 1) + NB + "FTE сопровождения с пилота, юридическая "
      "проверка сценариев — " + mln(av("legal_scen") / 1e6, 1) + " до пилота, обращения о сценариях.")
    w("")

    # ------------------------------------------------------------ 2. Сценарный канал
    w("## %d. Сценарный канал: сценарии «что будет, если…»" % SEC_CHANNEL)
    w("")
    w("Сценарий — расчёт на данных клиента, а не реклама и не совет: что будет с деньгами, если сделать так или "
      "иначе. Вариант «ничего не менять» равноправен, ничего не выбрано заранее, кредитный вариант — только "
      "в расчёте покупки и только при всех условиях правовой рамки. Для банка это канал продуктов: накопительный "
      "счёт, кредитная карта и рассрочка; условия продукта показываются внутри приложения.")
    w("")
    w("### %d.1. Что считаем и на какой базе" % SEC_CHANNEL)
    w("")
    cells_end = str(b["pilot"]["scenario_cells_last_month"])
    w(table(["Событие", "Кто видит", "Как считаем (базовый сценарий)"], [
        ["Аванс и зарплата: карточка «можно отложить»",
         "в пилоте — ячейка «сценарии вкл» (" + pct(av("scen_share"), 0) + " тестовой группы); на раскатке — ячейка "
         "«вкл» (" + pct(av("scen_share_roll"), 0) + " активных) до месяца " + cells_end + "; после ячеек — все "
         "активные, только если доля новых денег не ниже порога " + code("pay_be_new") + " (" + code("pay_on")
         + "; в базе — " + ("да" if av("pay_on") else "нет") + ")",
         typo("%s выплаты в месяц (%s) × доля выплат с карточкой %s (%s) × перевод %s (%s) × выплата после НДФЛ %s (%s) × доля выплаты %s (%s) × срок на счёте %s мес. (%s) = прирост остатков %s на активного (%s)" % (
             num(av("payouts_pm"), 0), code("payouts_pm"), pct(av("pay_cover"), 0), code("pay_cover"),
             pct(av("pay_conv"), 0), code("pay_conv"), rub(av("payout_net"), 0), code("payout_net"),
             pct(av("pay_share"), 0), code("pay_share"), num(av("pay_hold"), 1), code("pay_hold"),
             rub(av("pay_bal"), 0), code("pay_bal")))],
        ["Кнопка «Планирую покупку»: свои деньги, перенос, «Копить к дате», «Пока не решать», карта или рассрочка",
         "ячейка «вкл» до месяца " + cells_end + ", затем все активные; кредитные варианты до гейта 2 своего "
         "продукта (рассрочка — месяц " + gm(b["pilot"]["installment_for_all_month"]) + ", карта — "
         + ("гейт 2 не наступает, пока маржа " + code("card_margin") + " не больше нуля"
            if card_gate(g2b["purchase_card"]) == "не наступает" else "месяц " + gm(b["pilot"]["purchase_card_for_all_month"]))
         + ") — только тестовая группа пилота и кредитная доля раскатки",
         typo("расчёт за год %s (%s) × кредитный вариант прошёл все условия %s (%s) × переход и заявка %s (%s) × одобрение %s (%s) = %s выдачи на 1 000 активных в год; половина — карты (%s)" % (
             pct(av("p_purch"), 0), code("p_purch"), pct(av("p_credit_ok"), 0), code("p_credit_ok"),
             pct(av("c_deeplink"), 0), code("c_deeplink"), pct(av("approve"), 0), code("approve"),
             num(CH["base"]["unit"]["issues_per_1000"], 2), code("card_share")))],
        ["Скоринг по признакам календаря",
         "новые кредиты календаря и сценариев с гейта 2",
         "снижение ожидаемых потерь (" + code("scoring_red") + ") — в базе 0 до ретро-теста риск-подразделения; "
         "данные выписок и выбор в сценариях признаками не становятся"],
        ["Удержание", "ячейка «вкл» до месяца " + cells_end + "; после ячеек от остальных сценариев — все активные, "
         "от сценария выплаты — только если его получают все (" + code("pay_on") + "; в базе — "
         + ("да" if av("pay_on") else "нет") + ")",
         "дополнительное снижение оттока «вкл − выкл» " + pp(av("dchurn_scen"), 2) + " в год (" + code("dchurn_scen")
         + ") — четверть эффекта календаря; доля сценария выплаты в нём — " + pct(av("ret_pay_share"), 1) + " ("
         + code("ret_pay_share") + ", по касаниям в ячейке пилота, допущение): после ячеек удержание от сценария "
         "выплаты сохраняется, только если сценарий выплаты получают все (" + code("pay_on") + ")"],
    ]))
    w("")
    w("Экономика остатков: на рубле новых денег (иначе ушёл бы в другой банк или был бы потрачен сразу) банк "
      "зарабатывает FTP пассивов − ставка счёта, на рубле, переложенном с карты, теряет ставку счёта. Маржа "
      + code("pay_margin") + " = доля новых × (FTP пассивов − ставка карты) − (ставка счёта − ставка карты) = "
      + pct(av("pay_margin"), 2) + " годовых в базе; ноль — при доле новых денег " + code("pay_be_new") + " = "
      + pct(av("pay_be_new"), 1) + ". Ставка счёта " + code("sav_rate") + " — средняя базовая ставка накопительных "
      "счетов крупнейших банков. В демо-данных приложения — те же ставки, что в базе модели: "
      + pct(av("sav_rate"), 2) + " (" + code("sav_rate") + "), " + pct(av("loan_rate"), 0) + " (" + code("loan_rate")
      + "), " + pct(av("card_rate"), 1) + " (" + code("card_rate") + "), условно. Ориентир доли новых денег — "
      "переводы зарплатных клиентов на свои счета в других банках (" + code("pay_new") + ", раздел "
      + str(SEC_ASSUME) + ").")
    w("")
    w("Экономика карты: покупка " + rub(av("purch_amt"), 0) + " (" + pct(av("card_util"), 0) + " среднего лимита "
      + rub(av("card_limit"), 0) + ") — интерчейндж " + pct(av("ic_net"), 1) + " за вычетом кешбэка, FTP и капитал на "
      + num(av("card_days"), 0) + NB + "дн. льготного долга, выпуск " + rub(av("card_issue"), 0) + ". "
      + pct(av("card_revolve"), 0) + " карт не гасятся по плану: их долг несёт FTP, стоимость риска "
      + pct(av("card_cor"), 0) + " и капитал, а проценты по ПСК " + pct(av("card_rate"), 1) + " модель доходом не "
      "считает, пока нет данных когорты (" + code("card_int_share") + " = 0). Итог — " + rub(av("card_margin"), 0)
      + " на карту.")
    w("")
    w("### %d.2. Без двойного счёта" % SEC_CHANNEL)
    w("")
    w(table(["Сценарный драйвер", "С чем мог бы пересечься", "Как разделили"], [
        ["R10 — остатки сценария выплаты", "R3 — накопительные цели",
         "R10 — разница «вкл − выкл» по всем сберегательным продуктам (SC12), R3 — эффект целей «выкл» против "
         "контроля. Подсказку «Отложить из отпускных» в ячейке «вкл» заменяет карточка выплаты — не складываем. "
         "Ставка одна — " + code("sav_rate") + " = " + code("dep_rate")],
        ["R11 — удержание от сценариев", "R4 — удержание календарём",
         "R4 — снижение оттока «выкл» против контроля (" + code("dchurn") + "), R11 — только дополнительное «вкл − выкл» ("
         + code("dchurn_scen") + "); маржа клиента одна (" + code("client_margin") + ")"],
        ["R12, R13 — карта и рассрочка из расчёта покупки", "R1, R2 — «мостик» и рассрочка в момент нехватки",
         "при нехватке в прогнозе кредитный вариант в расчёте не показывается, поэтому с «мостиком» он не "
         "пересекается; рассрочка, которую расчёт забрал у карточки крупного платежа, — перераспределение: "
         "оно уже в разнице «вкл − выкл» (пара 19 метрик), а K вычитает спрос из других каналов"],
        ["R12 — интерчейндж с покупки", "R5 — траты по карте банка",
         "в R12 — только первая покупка по новой карте; последующие траты — в R5 и обороте B17, к карте не "
         "прибавляем"],
        ["R14 — скоринг", "R8 — потери по кредитным картам",
         "R8 — потери действующего портфеля карт у активных пользователей (" + code("loss_red") + "), R14 — отбор "
         "по новым кредитам календаря и сценариев с гейта 2; в базе R14 = 0"],
        ["C7 — затраты сценариев", "C1–C6",
         "отдельные FTE ИТ банка до пилота и сопровождения, юридическая проверка сценариев и обращения о "
         "сценариях; команда продукта и общая поддержка — в C1 и C4"],
        ["Импорт выписок", "R1, R2, R6, R10–R13",
         "множитель импорта " + code("imp_mult") + " — только к накопительным целям (R3); к кредиту и сценариям не "
         "применяется (" + IMPORT_RULE + "), к предложениям партнёров — тоже: они от выписок не зависят и при "
         "согласии клиента"],
        ["R11 — удержание от сценария выплаты", "R10 — остатки сценария выплаты",
         "разные эффекты одного сценария: R10 — маржа на остатки, R11 — маржа удержанного клиента; после ячеек оба "
         "есть, только если сценарий выплаты получают все (" + code("pay_on") + ")"],
    ]))
    w("")
    w("### %d.3. Юнит-экономика сценарного канала" % SEC_CHANNEL)
    w("")
    ue_rows = [
        ("scen_net", "Вклад канала на активного пользователя в 2029 году (R10–R14 − C7)", lambda x: rub(x, 2)),
        ("pay_bal", "Прирост остатков на активного пользователя со сценарием выплаты (" + code("pay_bal") + ")",
         lambda x: rub(x, 0)),
        ("pay_margin", "Чистая маржа банка на остаток сценария выплаты (" + code("pay_margin") + "), годовых",
         lambda x: pct(x, 2)),
        ("pay_be_new", "Доля новых денег, при которой остатки окупаются (" + code("pay_be_new") + ")",
         lambda x: pct(x, 1)),
        ("issues_per_1000", "Выдач из расчёта покупки на 1" + NB + "000 активных в год", lambda x: num(x, 2)),
        ("card_margin", "Маржа на одну карту (" + code("card_margin") + ")", lambda x: rub(x, 0)),
        ("inst_s_margin", "Маржа на одну рассрочку (" + code("inst_s_margin") + ")", lambda x: rub(x, 0)),
        ("scen_el", "Ожидаемые потери на одну выдачу (" + code("scen_el") + ")", lambda x: rub(x, 0)),
    ]
    rows = [[name] + [f(CH[sc]["unit"][key]) for sc in SCEN] for key, name, f in ue_rows]
    rows.append(["Сценарий выплаты после ячеек — у всех (" + code("pay_on") + ")"] + [
        "да" if CH[sc]["payday_for_all_after_cells"] else "нет" for sc in SCEN])
    rows.append(["Выдач карт и рассрочек из расчёта покупки в 2029 году"] + [
        num(CH[sc]["credit_issues_2029"], 0) for sc in SCEN])
    rows.append(["Переводов из сценария выплаты в 2029 году"] + [num(CH[sc]["payday_transfers_2029"], 0) for sc in SCEN])
    rows.append(["Прирост остатков на конец 2029 года (после ячеек — только если " + code("pay_on") + " = «да»)"]
                + [mln(CH[sc]["balance_end_2029_mln_rub"], 1) for sc in SCEN])
    rows.append(["Наибольший прирост остатков за 5 лет"] + [mln(CH[sc]["balance_peak_mln_rub"], 1) for sc in SCEN])
    rows.append(["Доход канала за 3 года (R10–R14), до налога"] + [mln(CH[sc]["revenue_3y_mln_rub"], 1) for sc in SCEN])
    rows.append(["Затраты канала за 3 года (C7), до налога"] + [mln(CH[sc]["costs_3y_mln_rub"], 1) for sc in SCEN])
    rows.append([bold("Вклад канала в NPV за 3 года")] + [bold(mln(CH[sc]["npv_3y_mln_rub"], 1, plus=True)) for sc in SCEN])
    rows.append(["То же за 5 лет (справочно)"] + [mln(CH[sc]["npv_5y_mln_rub"], 1, plus=True) for sc in SCEN])
    w(table(["Показатель"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    w("### %d.4. Вклад сценарного канала в NPV за 3 года, млн%s₽" % (SEC_CHANNEL, NB))
    w("")
    rows = []
    for key, cd, name in SCEN_REV:
        rows.append([cd + ". " + name] + [num(CH[sc]["npv_3y_by_driver_mln_rub"][key], 1, plus=True) for sc in SCEN])
    rows.append(["C7. Затраты сценарного канала (вычитаются)"] + [
        num(-CH[sc]["npv_3y_by_driver_mln_rub"]["scenarios"], 1) for sc in SCEN])
    rows.append([bold("Вклад канала")] + [bold(num(CH[sc]["npv_3y_mln_rub"], 1, plus=True)) for sc in SCEN])
    rows.append(["NPV проекта за 3 года без канала"] + [num(CH[sc]["npv_without_channel_3y_mln_rub"], 1) for sc in SCEN])
    rows.append([bold("NPV проекта за 3 года со сценарным каналом")] + [bold(num(S[sc]["npv_3y_mln_rub"], 1)) for sc in SCEN])
    w(table(["Драйвер"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    w("### %d.5. Что показывает расчёт" % SEC_CHANNEL)
    w("")
    conv_be = be["scenario_channel_payday_conversion_npv3_zero"]
    w("- **Остатки решают долю новых денег, а не конверсию.** При доле новых денег " + pct(av("pay_new"), 0)
      + (" каждый дополнительный перевод увеличивает убыток банка: конверсии, при которой канал окупается, нет."
         if conv_be is None else "; канал окупается при переводе после " + pct(conv_be, 1) + " показов.")
      + " Остатки сценария выплаты окупаются при доле новых денег от " + pct(be["payday_new_money_share_break_even"], 1)
      + ", весь канал за 3 года — от " + pct(be["scenario_channel_new_money_share_npv3_zero"], 1) + ": выше порога "
      "сценарий выплаты после ячеек получают все, и остатки становятся плюсом. Долю новых денег показывает прирост "
      "всех остатков клиента — карта и сберегательные продукты — к приросту сберегательных, и измеряет её раскатка "
      "по ячейкам (раздел " + str(SEC_PILOT) + ")."
      + ("" if CH["base"]["payday_for_all_after_cells"] else
         " В базе доля новых денег ниже порога, поэтому после ячеек (с месяца "
         + str(b["pilot"]["scenario_cells_end_month"]) + ") сценарий выплаты не продолжается — а с ним и удержание "
         "от него: наибольший прирост остатков — " + mln(CH["base"]["balance_peak_mln_rub"], 1) + " в ячейке «вкл», "
         "к концу 2029 года — " + mln(CH["base"]["balance_end_2029_mln_rub"], 1) + "."))
    PD = data["payday_scenario"]
    p3, p5 = PD["npv_3y_mln_rub"], PD["npv_5y_mln_rub"]
    w("- **Сценарий выплаты целиком — остатки и удержание.** Остатки (R10) — " + mln(p3["r10"], plus=True)
      + " за 3 года и " + mln(p5["r10"], plus=True) + " за 5 лет; удержание от сценария выплаты (доля "
      + code("ret_pay_share") + " = " + pct(PD["ret_pay_share"], 1) + " в R11) — " + mln(p3["retention"], plus=True)
      + " и " + mln(p5["retention"], plus=True) + "; вместе — " + mln(p3["total"], plus=True) + " и "
      + mln(p5["total"], plus=True) + ". Правило "
      + code("pay_on") + " включает сценарий выплаты у всех после ячеек по одному порогу " + code("pay_be_new") + " = "
      + pct(PD["new_money_break_even_balances_only"], 1) + " — только по остаткам. С удержанием вклад «у всех после "
      "ячеек» до месяца 60 равен нулю уже при доле новых денег "
      + pct(PD["new_money_break_even_with_retention_to_60"], 1) + ". Цена обоих вариантов в базе (доля новых денег "
      + pct(av("pay_new"), 0) + "): сценарий выплаты после ячеек только в ячейках — NPV за 3 / 5 лет "
      + mln(p3["npv_payday_off_after_cells"]) + " / " + mln(p5["npv_payday_off_after_cells"], plus=True)
      + "; у всех — " + mln(p3["npv_payday_all_after_cells"]) + " / " + mln(p5["npv_payday_all_after_cells"], plus=True)
      + ". Какое правило применяет банк — порог " + code("pay_be_new") + " или порог с удержанием, — записывает "
      "паспорт пилота.")
    w("- **Карта из расчёта гасится по плану — и поэтому не зарабатывает.** " + rub(av("card_margin"), 0)
      + " на карту в базе и " + rub(A["card_margin"]["values"]["opt"], 0) + " в оптимистичном сценарии: "
      "интерчейндж с покупки не покрывает фондирование и капитал льготного периода и выпуск. Если доход по картам "
      "из расчёта растёт, потому что клиенты не гасят их по плану, — это сигнал к пересмотру условий (пара 18 "
      "метрик), а не успех.")
    cards = g2b["purchase_card"]["cards_before_gate2"]
    no_card_gate = card_gate(g2b["purchase_card"]) == "не наступает"
    w("- **Кредитных выдач мало, и это ожидаемо.** Около " + num(CH["base"]["credit_issues_2029"], 0)
      + " карт и рассрочек из расчёта покупки в 2029 году у банка из топ-10. " + num(av("cohort_cards"), 0)
      + "-я карта для вывода о погашении по плану набирается к месяцу " + gm(g2b["purchase_card"]["cards_month"])
      + (", но гейт 2 карты не наступает, пока её маржа " + code("card_margin") + " не больше нуля: за 5 лет у "
         "кредитной доли раскатки — около " if no_card_gate else
         ", к гейту 2 карты (месяц " + gm(g2b["purchase_card"]["gate_month"]) + ") — около ")
      + num(cards, 0) + " " + plural(cards, "карты", "карт", "карт") + ".")
    w("- **Удержание — главный плюс и главное допущение канала.** "
      + mln(CH["base"]["npv_3y_by_driver_mln_rub"]["scenario_retention"], 1, plus=True)
      + " за 3 года в базе; без него NPV проекта — " + mln(st["without_scenario_retention"]["npv_3y"]) + ". Канал "
      "окупается за 3 года при снижении оттока от сценариев на " + pp(be["scenario_channel_churn_reduction_pp_npv3_zero"], 2)
      + " в год, а оптимистичное значение — " + pp(A["dchurn_scen"]["values"]["opt"], 2) + " в год. Измеряет его "
      "раскатка по ячейкам «вкл / выкл» — и только вместе с удержанием календаря: отдельно мощность проверки — "
      + pct(sm["power_scenario_retention_alone"], 0) + " (раздел " + str(SEC_PILOT) + ".5).")
    w("- **Скоринг — только как возможность.** В базе ноль до ретро-теста риск-подразделения; в оптимистичном "
      "сценарии минус " + pct(A["scoring_red"]["values"]["opt"], 0) + " ожидаемых потерь по новым кредитам дают "
      + mln(CH["opt"]["npv_3y_by_driver_mln_rub"]["scoring_calendar_features"], 1, plus=True) + " за 3 года.")
    w("- **В оптимистичном сценарии канал — сильный драйвер:** " + mln(CH["opt"]["npv_3y_mln_rub"], 1, plus=True)
      + " за 3 года при доле новых денег " + pct(A["pay_new"]["values"]["opt"], 0) + " (выше порога "
      + pct(A["pay_be_new"]["values"]["opt"], 1) + "), переводе после " + pct(A["pay_conv"]["values"]["opt"], 0)
      + " показов и сроке на счёте " + num(A["pay_hold"]["values"]["opt"], 0) + NB + "мес.")
    w("")

    # ------------------------------------------------------------ 3. Сценарии
    w("## %d. Сценарии" % SEC_SCEN)
    w("")
    g2o = c.G2["opt"]
    w("Сценарий меняет сразу все входные величины. Пессимистичный — эффекты на нижней границе; доступ к песочнице "
      "и ИБ-допуск на 3 месяца позже (пилот с месяца " + str(Pl["pess"]["start_month"]) + ", гейт 1 — "
      + str(Pl["pess"]["gate_month"]) + "); консервативный банк откладывает раскатку на 6 месяцев после гейта "
      "(условно, месяц " + str(Pl["pess"]["scale_start_month"]) + "); кредитные когорты за 5 лет не набираются. "
      "Оптимистичный — цели пилота достигнуты, раскатка через месяц после гейта (месяц "
      + str(Pl["opt"]["scale_start_month"]) + "), гейт 2: «мостик» — месяц " + gm(g2o["bridge"]["gate_month"])
      + ", рассрочка — " + gm(g2o["installment"]["gate_month"]) + ", карта — "
      + ("не наступает (маржа " + code("card_margin") + " и в оптимистичном сценарии не больше нуля)"
         if card_gate(g2o["purchase_card"]) == "не наступает" else gm(g2o["purchase_card"]["gate_month"]))
      + ". Если результаты пилота ниже порога гейта 1, банк останавливает проект (раздел " + str(SEC_PILOT) + ").")
    w("")
    rows = []

    def ki(key, fmtf):
        return [fmtf(S[sc]["key_inputs"][key]) for sc in SCEN]
    rows.append(["Доля подключивших за первый год раскатки (%s)" % code("conn_share")] + ki("conn_share", lambda x: pct(x, 0)))
    rows.append(["Доля активных среди подключивших (%s)" % code("active_share")] + ki("active_share", lambda x: pct(x, 0)))
    rows.append(["Пилот / гейт 1 / раскатка, месяц"] + [
        "%d / %d / %d" % (Pl[sc]["start_month"], Pl[sc]["gate_month"], Pl[sc]["scale_start_month"]) for sc in SCEN])
    rows.append(["Гейт 2: «мостик» / рассрочка / карта из расчёта покупки, месяц"] + [
        gm(Pl[sc]["bridge_for_all_month"]) + " / " + gm(Pl[sc]["installment_for_all_month"]) + " / "
        + card_gate(c.G2[sc]["purchase_card"]) for sc in SCEN])
    rows.append(["Снижение оттока зарплатных клиентов (%s)" % code("dchurn")] + ki("dchurn", lambda x: pp(x, 1)))
    rows.append(["Маржа зарплатного клиента в год (%s)" % code("client_margin")] + ki("client_margin", rub))
    rows.append(["Прирост трат по карте: календарь + MCC (%s + %s)" % (code("uplift_cal"), code("uplift_mcc"))] + [
        pct(S[sc]["key_inputs"]["uplift_cal"] + S[sc]["key_inputs"]["uplift_mcc"], 1) for sc in SCEN])
    rows.append(["Снижение потерь по кредитным картам (%s)" % code("loss_red")] + ki("loss_red", lambda x: pct(x, 1)))
    rows.append(["Каннибализация кредитного дохода K (%s)" % code("cannib")] + ki("cannib", lambda x: num(x, 1)))
    rows.append(["Ставка накопительного счёта (%s = %s)" % (code("sav_rate"), code("dep_rate"))] + ki("sav_rate", lambda x: pct(x, 2)))
    rows.append(["Скидка FTP пассивов к FTP активов (%s)" % code("ftp_liab_disc")] + ki("ftp_liab_disc", lambda x: pp(x, 0)))
    rows.append(["Коэффициент риска для капитала (%s)" % code("rw")] + ki("rw", lambda x: num(x, 1)))
    rows.append(["Перевод после карточки выплаты (%s)" % code("pay_conv")] + ki("pay_conv", lambda x: pct(x, 0)))
    rows.append(["Доля новых денег в остатках сценария выплаты (%s)" % code("pay_new")] + ki("pay_new", lambda x: pct(x, 0)))
    rows.append(["Снижение оттока от сценариев (%s)" % code("dchurn_scen")] + ki("dchurn_scen", lambda x: pp(x, 2)))
    rows.append(["Активные пользователи в 2029 году, в среднем"] + [
        num(S[sc]["active_users_avg_by_year"][2] / 1000, 1) + NB + "тыс." for sc in SCEN])
    rows.append(["Доход и экономия за 3 года"] + [mln(S[sc]["totals_3y_mln_rub"]["revenue"]) for sc in SCEN])
    rows.append(["Затраты за 3 года"] + [mln(S[sc]["totals_3y_mln_rub"]["costs"]) for sc in SCEN])
    rows.append(["ROI за 3 года (до налога)"] + [pct(S[sc]["roi_3y"], 1) for sc in SCEN])
    rows.append([bold("NPV за 3 года, после налога")] + [bold(mln(S[sc]["npv_3y_mln_rub"])) for sc in SCEN])
    rows.append([bold("NPV за 5 лет, после налога")] + [bold(mln(S[sc]["npv_5y_mln_rub"])) for sc in SCEN])
    rows.append(["из NPV за 3 года — сценарный канал"] + [mln(CH[sc]["npv_3y_mln_rub"], 1, plus=True) for sc in SCEN])
    rows.append([bold("Простая окупаемость, месяц")] + [bold(payback_short(S[sc]["payback_month"])) for sc in SCEN])
    rows.append(["Дисконтированная окупаемость, месяц"] + [payback_short(S[sc]["discounted_payback_month"]) for sc in SCEN])
    rows.append(["Максимальная потребность в финансировании"] + [mln(S[sc]["peak_funding_mln_rub"]) for sc in SCEN])
    rows.append(["Цена пилота: потери, если остановиться на гейте 1"] + [
        mln(Pl[sc]["loss_if_stopped_at_gate_mln_rub"]) for sc in SCEN])
    rows.append(["NPV вперёд от гейта 1 за 3 года от начала раскатки"] + [
        mln(Pl[sc]["forward_npv_decision_mln_rub"], plus=True) for sc in SCEN])
    w(table(["Показатель"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    w("Оценка масштаба — банк-лидер: те же базовые допущения при " + num(av("mau_leader"), 1) + NB + "млн MAU "
      "онлайн-банка (оценка рынка, сценарий 1; в показатель входит и веб-версия). У лидера втрое больше зарплатных "
      "клиентов и сложнее ландшафт, поэтому ИТ банка × " + num(av("leader_it_mult"), 1) + " ("
      + code("leader_it_mult") + ") и постоянная инфраструктура × " + num(av("leader_infra_mult"), 2) + " ("
      + code("leader_infra_mult") + ") — условно. ROI за 3 года — " + pct(L["roi_3y"], 1) + ", NPV за 3 года — "
      + mln(L["npv_3y_mln_rub"], plus=True) + ", за 5 лет — " + mln(L["npv_5y_mln_rub"], plus=True) + ", "
      "простая окупаемость — " + payback(L["payback_month"]) + ", " + disc_pb(L["discounted_payback_month"])
      + ". Запас по затратам: NPV за 3 года = 0 при росте всех затрат на " + pct(L["cost_margin_3y"], 0)
      + " (за 5 лет — на " + pct(L["cost_margin_5y"], 0) + "). Без масштабирования затрат NPV за 3 года был бы "
      + mln(L["npv_3y_without_cost_scaling_mln_rub"], plus=True) + ".")
    w("")

    # ------------------------------------------------------------ 4. P&L
    w("## %d. P&L базового сценария, млн%s₽" % (SEC_PL, NB))
    w("")
    plm = b["pl_mln_rub"]
    rows = []

    def plrow(key, label, code_="", strong=False):
        arr = plm[key]["years"][:3]
        cells = [num(x, 1) for x in arr] + [num(plm[key]["total_3y"], 1)]
        if strong:
            cells = [bold(x) for x in cells]
            label = bold(label)
        rows.append([code_, label] + cells)
    for key, cd, name in REV:
        plrow(cd, name, cd)
    plrow("Rtot", "Доход и экономия, всего", strong=True)
    for key, cd, name in COST:
        plrow(cd, name, cd)
    plrow("Ctot", "Затраты, всего", strong=True)
    plrow("profit", "Прибыль до налога", strong=True)
    plrow("tax", "Налог на прибыль " + pct(meta["tax_rate"], 0) + " (при убытке — уменьшение налога банка)")
    plrow("profit_after_tax", "Прибыль после налога", strong=True)
    plrow("scen_net", "из прибыли до налога — сценарный канал (R10–R14 − C7)")
    rows.append(["", "Накопленный поток до налога на конец года"] + [num(x, 1) for x in plm["cum"][:3]] + [""])
    rows.append(["", "То же после налога"] + [num(x, 1) for x in plm["cum_after_tax"][:3]] + [""])
    w(table(["Код", "Статья", "2027", "2028", "2029", "Итого 3 года"], rows))
    w("")
    ext = b["extension_2030_2031"]
    w("Справочно, продление тех же допущений: прибыль до налога " + mln(ext["profit_mln_rub"][0], plus=True)
      + " в 2030 году и " + mln(ext["profit_mln_rub"][1], plus=True) + " в 2031 году; накопленный поток выходит в "
      "плюс — " + payback(b["payback_month"]) + " (простая окупаемость), дисконтированный поток после налога — "
      + payback(b["discounted_payback_month"]) + ".")
    w("")
    if plm["R3"]["total_3y"] < 0 or plm["R10"]["total_3y"] < 0:
        neg = [x for x in ("R3", "R10") if plm[x]["total_3y"] < 0]
        names = {"R3": "Накопительные цели (R3)", "R10": "Остатки сценария выплаты (R10)"}
        head = (names["R3"] + " и остатки сценария выплаты (R10) в минусе" if len(neg) == 2
                else names[neg[0]] + " в минусе")
        why = ("при ставке накопительного счёта " + pct(av("sav_rate"), 2) + " и FTP пассивов " + pct(av("ftp_liab"), 0)
               + " банк зарабатывает на новых деньгах " + pp(av("ftp_liab") - av("sav_rate"), 2)
               + " годовых, а на деньгах, переложенных с карты, теряет ставку счёта")
        if neg == ["R10"]:
            tail = ("; доля новых денег в остатках сценария выплаты в базе — " + pct(av("pay_new"), 0) + " при пороге "
                    + pct(av("pay_be_new"), 1) + " (" + code("pay_be_new") + "), поэтому сценарий выплаты работает "
                    "только в ячейке «вкл» и после ячеек на всех не выходит. Накопительные цели — в плюсе: доля "
                    "новых денег у копилки под крупный платёж выше (" + code("new_money") + " = "
                    + pct(av("new_money"), 0) + ").")
        else:
            tail = "."
        w(head + ": " + why + tail + " Проценты на отложенном — ценность для клиента (раздел " + str(SEC_CLIENT)
          + "); успех считаем по инкрементальным остаткам и доле новых денег, а не по числу целей и переводов.")
        w("")

    # ------------------------------------------------------------ 5. Юнит-экономика
    w("## %d. Юнит-экономика: на активного пользователя в год, 2029, ₽" % SEC_UE)
    w("")
    w("Активный пользователь — открывал календарь в месяце. Суммы — до налога.")
    w("")
    rows = []
    rows.append(["Активные пользователи, в среднем"] + [num(U[sc]["active_users_avg"], 0) for sc in SCEN])
    for key, cd, name in REV:
        rows.append([cd + ". " + name] + [num(U[sc]["revenue_by_driver"][key], 1) for sc in SCEN])
    rows.append([bold("Доход и экономия")] + [bold(num(U[sc]["revenue_total"], 1)) for sc in SCEN])
    rows.append(["Переменные затраты"] + [num(U[sc]["variable_costs"], 1) for sc in SCEN])
    rows.append([bold("Маржинальный доход")] + [bold(num(U[sc]["contribution"], 1)) for sc in SCEN])
    rows.append(["Постоянные затраты"] + [num(U[sc]["fixed_costs"], 1) for sc in SCEN])
    rows.append([bold("Прибыль на активного")] + [bold(num(U[sc]["profit"], 1)) for sc in SCEN])
    rows.append(["из неё сценарный канал"] + [num(U[sc]["scenario_channel_net"], 1) for sc in SCEN])
    rows.append(["Безубыточность 2029 года: активных пользователей"] + [
        num(U[sc]["break_even_active_users"], 0) if U[sc]["break_even_active_users"] is not None else "не достигается"
        for sc in SCEN])
    rows.append(["То же как доля подключивших среди зарплатных MAU"] + [
        pct(U[sc]["break_even_connection_share"], 1) if U[sc]["break_even_connection_share"] is not None
        else "не достигается" for sc in SCEN])
    w(table(["Показатель"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    if U["pess"]["contribution"] < 0:
        w("В пессимистичном сценарии маржинальный доход на активного пользователя отрицательный: эффекты слабее "
          "переменных затрат на поддержку и инфраструктуру, и масштаб не помогает. Это и есть случай, когда гейт 1 "
          "должен остановить проект.")
        w("")

    # ------------------------------------------------------------ 6. Клиент
    w("## %d. Ценность для клиента, ₽ на активного пользователя в год" % SEC_CLIENT)
    w("")
    C = {sc: S[sc]["client_value_rub_per_active_user_year"] for sc in SCEN}
    rows = [
        ["Не взял заём МФО: нехватку видно заранее"] + [num(C[sc]["avoided_mfo_loans"], 0) for sc in SCEN],
        ["Проценты на накопительной цели под крупный платёж"] + [num(C[sc]["interest_on_savings_goals"], 0) for sc in SCEN],
        ["Проценты на остатке, отложенном по сценарию выплаты (верхняя граница)"] + [
            num(C[sc]["interest_on_payday_savings"], 0) for sc in SCEN],
        ["Отменил ненужную подписку"] + [num(C[sc]["cancelled_subscriptions"], 0) for sc in SCEN],
        ["Заплатил проценты по «мостику» и рассрочке"] + [num(C[sc]["interest_paid_on_bridge_and_installment"], 0) for sc in SCEN],
        ["Заплатил проценты по карте и рассрочке из расчёта покупки"] + [
            num(C[sc]["interest_paid_on_purchase_credit"], 0) for sc in SCEN],
        [bold("Чистая выгода клиента")] + [bold(num(C[sc]["net"], 0)) for sc in SCEN],
        ["Всего для активных пользователей в 2029 году"] + [mln(C[sc]["total_2029_mln_rub"]) for sc in SCEN],
    ]
    w(table(["Составляющая"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    w("Заём МФО на сумму и срок «мостика» (" + rub(av("bridge_amt")) + " на "
      + num(av("bridge_days"), 0) + NB + "дней) по среднерыночной ПСК " + pct(av("mfo_psk"), 1)
      + " обошёлся бы клиенту в " + rub(av("mfo_cost")) + ". Проценты клиента по кредиту банка "
      "показаны со знаком минус: календарь не прячет цену кредита и всегда показывает её в рублях, а в расчёте "
      "покупки рядом всегда есть вариант без долга. Проценты по картам, не погашенным по плану, клиент платит, "
      "даже если банк пока не считает их доходом. Проценты на отложенном — верхняя граница: часть этих денег "
      "клиент держал бы под процент и в другом банке; сценарий выплаты учитывается только там, где клиент его "
      "видит (ячейка «вкл», после ячеек — все, если доля новых денег не ниже порога). Кроме денег клиент получает "
      "предсказуемость — это проверяет метрика пилота V6.")
    w("")

    # ------------------------------------------------------------ 7. Чувствительность
    w("## %d. Чувствительность и точка безубыточности" % SEC_SENS)
    w("")
    w("Торнадо: одна величина — пессимистичное или оптимистичное значение, остальные — базовые; месяцы гейта 2 — "
      "как в базе. NPV за 3 года после налога, базовый — " + mln(sn["base_npv_3y_mln_rub"]) + ". Строки MAU "
      "приложения и ставки дисконтирования — полный пересчёт модели: по ним NPV нелинеен. MAU проверяем только "
      "вниз: в источнике " + code("mau") + " канал не указан, а календарь работает только в мобильном приложении; "
      "доля приложения " + pct(av("app_share_lo"), 0) + " (" + code("app_share_lo") + ") — нижняя граница проверки "
      "(условно). Ставку дисконтирования проверяем на " + pct(av("sens_disc_lo"), 0) + " и "
      + pct(av("sens_disc_hi"), 0) + " (" + code("sens_disc_lo") + ", " + code("sens_disc_hi") + "); вместе со "
      "ставкой меняется и стоимость капитала " + code("cap_cost") + ".")
    w("")
    rows = []
    for row in sn["tornado"]:
        a = A.get(row["parameter"])
        if row["parameter"] == "card_uplift":
            f = lambda x: pct(x, 1)  # noqa: E731
        elif row["parameter"] in ("dchurn", "ftp_liab_disc"):
            f = lambda x: pp(x, 1)  # noqa: E731
        elif row["parameter"] == "dchurn_scen":
            f = lambda x: pp(x, 2)  # noqa: E731
        elif row["parameter"] in ("salary", "client_margin"):
            f = rub
        elif row["parameter"] == "mau":
            f = lambda x: num(x, 1) + NB + "млн"  # noqa: E731
        else:
            f = lambda x, fm=a["excel_format"]: fmt_value(x, fm)  # noqa: E731
        v = row["values"]
        rows.append([row["name"], f(v["pess"]) + " / " + f(v["base"]) + " / " + f(v["opt"]),
                     mln(row["npv_3y_mln_rub"]["pess"]), mln(row["npv_3y_mln_rub"]["opt"]),
                     mln(row["npv_5y_mln_rub"]["pess"], plus=True), mln(row["npv_5y_mln_rub"]["opt"], plus=True),
                     mln(row["swing_mln_rub"])])
    w(table(["Величина", "Значения: пессим. / база / оптим.", "NPV за 3 года при пессим.", "NPV за 3 года при оптим.",
             "NPV за 5 лет при пессим.", "NPV за 5 лет при оптим.", "Размах за 3 года"], rows))
    w("")
    pc = TOR["pay_conv"]
    if pc["npv_3y_mln_rub"]["opt"] < pc["npv_3y_mln_rub"]["pess"]:
        w("У перевода после карточки выплаты (" + code("pay_conv") + ") NPV при оптимистичном значении ниже, чем при "
          "пессимистичном: при доле новых денег " + pct(av("pay_new"), 0) + " маржа остатков отрицательная, и "
          "каждый перевод стоит банку денег.")
        w("")
    pn = TOR["pay_new"]
    if pn["values"]["opt"] >= av("pay_be_new") > pn["values"]["base"]:
        w("Оптимистичная доля новых денег (" + pct(pn["values"]["opt"], 0) + ") выше порога " + code("pay_be_new")
          + " = " + pct(av("pay_be_new"), 1) + ": сценарий выплаты после ячеек выходит на всех (" + code("pay_on")
          + " = 1), поэтому строка учитывает и маржу, и охват остатков.")
        w("")
    w("При каких значениях проект перестаёт окупаться (остальные величины — базовые):")
    w("")
    w("- NPV за 3 года = 0 при подключении " + bold(pct(be["connection_share_npv3_zero"], 1)) + " зарплатных MAU за "
      "первый год раскатки (база — " + pct(conn0, 0) + "), за 5 лет — при " + pct(be["connection_share_npv5_zero"], 1)
      + ".")
    w("- Или при эффектах в " + bold(num(be["effect_multiplier_npv3_zero"], 2) + " раза") + " выше базовых — "
      + rub(be["effect_per_active_user_2029_rub_npv3_zero"]) + " дохода и экономии на активного пользователя в "
      "2029 году вместо " + rub(U["base"]["revenue_total"]) + "; для NPV за 5 лет хватает множителя "
      + num(be["effect_multiplier_npv5_zero"], 2) + ".")
    w("- Доля активных для NPV за 3 года = 0 — " + pct(be["active_share_npv3_zero"], 1)
      + (" (больше 100" + NB + "%, то есть недостижима)" if be["active_share_npv3_zero"] > 1 else "")
      + " при базе " + pct(av("active_share"), 0) + "; снижение оттока — " + pp(be["churn_reduction_pp_npv3_zero"], 2)
      + " в год (база — " + pp(av("dchurn"), 0) + ").")
    w("- Годовая безубыточность 2029 года — уже при подключении " + pct(be["connection_share_annual_break_even_2029"], 1)
      + ": в установившемся режиме проект прибыльный, за 3 года ему не хватает времени.")
    w("- MAU мобильного приложения: NPV за 5 лет = 0 при " + bold(num(fr["mau_npv5_zero_mln"], 1) + NB + "млн")
      + " (" + pct(fr["mau_npv5_zero_share"], 1) + " от " + num(av("mau"), 0) + NB + "млн MAU онлайн-банка); при "
      + pct(fr["mau_mid"]["share"], 0) + " NPV за 3 / 5 лет — " + mln(fr["mau_mid"]["npv_3y_mln_rub"]) + " / "
      + mln(fr["mau_mid"]["npv_5y_mln_rub"], plus=True) + " (простая окупаемость — месяц "
      + payback_short(fr["mau_mid"]["payback_month"]) + "), при " + pct(fr["mau_lo"]["share"], 0) + " — "
      + mln(fr["mau_lo"]["npv_3y_mln_rub"]) + " / " + mln(fr["mau_lo"]["npv_5y_mln_rub"], plus=True) + " (месяц "
      + payback_short(fr["mau_lo"]["payback_month"]) + "). Пороги гейта 1 до старта пилота пересчитываем на MAU "
      "приложения банка.")
    w("- Ставка дисконтирования: NPV за 5 лет = 0 при " + bold(pct(fr["discount_rate_npv5_zero"], 1)) + "; при "
      + pct(fr["disc_lo"]["value"], 0) + " и " + pct(fr["disc_hi"]["value"], 0) + " NPV за 3 года — "
      + mln(fr["disc_lo"]["npv_3y_mln_rub"]) + " и " + mln(fr["disc_hi"]["npv_3y_mln_rub"]) + ", за 5 лет — "
      + mln(fr["disc_lo"]["npv_5y_mln_rub"], plus=True) + " и " + mln(fr["disc_hi"]["npv_5y_mln_rub"], plus=True)
      + ": к ставке вывод устойчив.")
    w("- Сценарный канал: остатки сценария выплаты окупаются при доле новых денег от "
      + pct(be["payday_new_money_share_break_even"], 1) + ", весь канал за 3 года — от "
      + pct(be["scenario_channel_new_money_share_npv3_zero"], 1) + " или при снижении оттока от сценариев на "
      + pp(be["scenario_channel_churn_reduction_pp_npv3_zero"], 2) + " в год; по конверсии в перевод — "
      + ("не достигается при базовой доле новых денег." if conv_be is None else "при " + pct(conv_be, 1) + "."))
    w("")
    RW = data["reviews"]["weak_effects"]
    w("Стресс базового сценария: без отдельных драйверов и мир слабых эффектов, NPV после налога.")
    w("")
    rows = [[typo(x["name"]), mln(x["npv_3y"]), mln(x["npv_5y"], plus=True)] for x in st.values()]
    rows.append(["Мир слабых эффектов (гейт 1 пройден): " + typo(wk["inputs"]), mln(wk["npv_3y_mln_rub"]),
                 mln(wk["npv_5y_mln_rub"], plus=True)])
    w(table(["Вариант", "NPV за 3 года", "NPV за 5 лет"], rows))
    w("")
    w("В мире слабых эффектов гейт 1 пройден, NPV вперёд от гейта — " + mln(wk["forward_npv_decision_mln_rub"], plus=True)
      + ", а накопленный убыток до налога к первому пересмотру раскатки (месяц " + str(wk["review1_month"]) + ") — "
      + mln(-wk["cum_pre_tax_review1_mln_rub"]) + ", ко второму (месяц " + str(wk["review2_month"]) + ") — "
      + mln(-wk["cum_pre_tax_review2_mln_rub"]) + "; прибыль до налога в эти месяцы — "
      + mln(wk["profit_review1_mln_rub"], 2) + " и " + mln(wk["profit_review2_mln_rub"], 2) + " в месяц. "
      + weak_reviews_text(c, "Этот исход") + " С месяца " + str(RW["profit_positive_from_month"]) + " календарь и в этом мире "
      "окупает текущие затраты, но затраты раскатки к этому времени уже понесены. Постоянная контрольная группа 20"
      + NB + "% убыток не уменьшает: NPV за 5 лет — " + mln(RW["holdout20"]["npv_5y_mln_rub"]) + " вместо "
      + mln(RW["npv_5y_mln_rub"]) + ", убыток к месяцу " + str(c.data["reviews"]["review2_month"]) + " — "
      + mln(RW["holdout20"]["loss_to_review2_mln_rub"]) + "; она даёт мощность проверки, а не защиту (раздел "
      + str(SEC_PILOT) + ".2).")
    w("")
    for key, label in (("grid_npv_3y_mln_rub", "NPV за 3 года"), ("grid_npv_5y_mln_rub", "NPV за 5 лет (справочно)")):
        g = sn[key]
        w("Сетка: " + label + ", млн" + NB + "₽ — доля подключивших × множитель всех эффектов.")
        w("")
        rows = []
        for i, cv_ in enumerate(g["connection_share"]):
            rows.append([bold(pct(cv_, 0))] + [num(x, 1) for x in g["values"][i]])
        w(table(["Подключение \\ эффекты"] + ["×" + num(m, 2) for m in g["effect_multiplier"]], rows))
        w("")
    w("Рычаги: что меняет решение банка (полный пересчёт модели, месяцы гейта 2 — по объёму когорт).")
    w("")
    rows = []
    for x in data["levers"]:
        rows.append([typo(x["name"]), x["who"], mln(x["npv_3y_mln_rub"]), dlt(x["delta_npv_3y_mln_rub"]),
                     mln(x["npv_5y_mln_rub"], plus=True), dlt(x["delta_npv_5y_mln_rub"]),
                     payback_short(x["payback_month"]),
                     gm(x["bridge_for_all_month"]) + " / " + gm(x["installment_for_all_month"]) + " / "
                     + card_gate({"gate_month": None if x["purchase_card_for_all_month"] > 60
                                  else x["purchase_card_for_all_month"],
                                  "card_margin_rub": g2b["purchase_card"]["card_margin_rub"]})])
    w(table(["Рычаг", "Кто решает", "NPV за 3 года", "Δ", "NPV за 5 лет", "Δ", "Простая окупаемость, месяц",
             "Гейт 2: «мостик» / рассрочка / карта, месяц"], rows))
    w("")
    lm = data["levers_measurement"]
    hmi = c.MI["holdout"]
    w("Рычаги измерения: постоянная контрольная группа 20" + NB + "% вместо 10" + NB + "% на те же "
      + months(av("holdout_months")) + " снижает минимальный измеримый эффект по оттоку с учётом волн раскатки с "
      + pp(hmi["churn_mde_active_pa_waves"], 2) + " до " + pp(lm["holdout20_churn_mde_active_pa_waves"], 2) + " в год "
      "на активного пользователя, а мощность проверки удержания — с " + pct(hmi["power_retention"], 0) + " до "
      + pct(lm["holdout20_power_retention"], 0) + "; цена — " + dlt(c.LV["holdout20"]["delta_npv_3y_mln_rub"]) + " / "
      + dlt(c.LV["holdout20"]["delta_npv_5y_mln_rub"]) + NB + "млн" + NB + "₽ к NPV за 3 / 5 лет (строка рычагов). "
      "Альтернатива той же цели — анализ по волнам раскатки (ступенчатый дизайн) с поправкой на период до старта; "
      "его мощность считается на данных банка. Календарь по умолчанию у тестовой группы, если согласия это "
      "допускают, снижает минимальный измеримый эффект в пилоте до "
      + pp(lm["default_calendar_churn_mde_active_pa"][0], 2) + " в год при доле активных "
      + pct(lm["default_calendar_active_share"][0], 0) + " и до " + pp(lm["default_calendar_churn_mde_active_pa"][1], 2)
      + " при " + pct(lm["default_calendar_active_share"][1], 0) + " (доли активных — условно): цель пилота в 2"
      + NB + "п." + NB + "п. становится проверяемой.")
    w("")

    # ------------------------------------------------------------ 8. Пилот
    w("## %d. Пилот и гейты: сколько стоит, какое решение и что измерим" % SEC_PILOT)
    w("")
    w("### %d.1. Цена пилота" % SEC_PILOT)
    w("")
    rows = [
        ["Клиентов в пилоте (тест + контроль)"] + [num(Pl[sc]["clients"], 0) for sc in SCEN],
        ["u — доля подключивших во всей тестовой группе к концу пилота"] + [pct(Pl[sc]["u_test_group"], 1) for sc in SCEN],
        ["Подключат календарь в тестовой группе"] + [num(Pl[sc]["test_connected"], 0) for sc in SCEN],
        ["Активные пользователи в тестовой группе"] + [num(Pl[sc]["test_active"], 0) for sc in SCEN],
        ["Доля активных во всей тестовой группе (u × R1)"] + [pct(Pl[sc]["active_share_of_test_group"], 2) for sc in SCEN],
        ["Пилот / гейт 1 / раскатка / партнёрские офферы, месяц"] + [
            "%d / %d / %d / %d" % (Pl[sc]["start_month"], Pl[sc]["gate_month"], Pl[sc]["scale_start_month"],
                                   Pl[sc]["partner_offers_month"]) for sc in SCEN],
        ["Пересмотры раскатки, месяц"] + ["%d / %d" % (Pl[sc]["review1_month"], Pl[sc]["review2_month"]) for sc in SCEN],
        ["Затраты до гейта 1: MVP и пилот"] + [mln(Pl[sc]["costs_to_gate_mln_rub"]) for sc in SCEN],
        ["из них с начала пилота до гейта 1"] + [mln(Pl[sc]["costs_pilot_to_gate_mln_rub"]) for sc in SCEN],
        [bold("Цена пилота: потери, если остановиться на гейте 1 (до налога)")] + [
            bold(mln(Pl[sc]["loss_if_stopped_at_gate_mln_rub"])) for sc in SCEN],
        ["То же после налога и с дисконтом к началу проекта"] + [mln(-Pl[sc]["pv_to_gate_mln_rub"]) for sc in SCEN],
    ]
    w(table(["Показатель"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    w("Пилот сам не окупается и не должен: его задача — за " + mln(G["pilot_price_mln_rub"]) + " проверить "
      "величины, от которых зависит решение на гейте 1. Затраты до гейта уже понесены, поэтому решение — по NPV "
      "вперёд от гейта.")
    w("")
    w("### %d.2. Решение на гейте 1: NPV вперёд от гейта, после налога" % SEC_PILOT)
    w("")
    fw = G["forward_npv_mln_rub"]
    w("Горизонт решения — 3 года от начала раскатки (в базе — до месяца " + str(fw["base"]["decision_end_month"])
      + "): за это время календарь проходит раскатку и два года работы на всех. 36 месяцев от начала проекта "
      "короче — раскатка начинается только в месяце " + str(b["pilot"]["scale_start_month"]) + "; 5 лет — справочно. "
      "Дисконт — к началу проекта, месяцы гейта 2 — как во входах.")
    w("")
    rows = []
    for kind, label in (("to_36", "до месяца 36"), ("decision", "3 года от начала раскатки"), ("to_60", "до месяца 60")):
        rows.append([label] + [mln(fw[x][kind], plus=True) for x in ("pess", "base", "opt", "leader")])
    rows[1] = [bold(x) for x in rows[1]]
    w(table(["NPV вперёд от гейта 1", SCEN_RU["pess"], SCEN_RU["base"], SCEN_RU["opt"], "Банк-лидер (база)"], rows))
    w("")
    th = G["thresholds"]
    mg = G["margin_over_threshold"]
    w(table(["Величина по итогам пилота (база — остальные значения)", "Порог: горизонт решения", "Порог: 5 лет",
             "В базе", "Запас базы"], [
        ["u — доля подключивших во всей тестовой группе к концу пилота", bold(pct(th["decision"]["u"], 1)),
         pct(th["five_years"]["u"], 1), pct(G["base_values"]["u"], 1), pct(mg["u"], 0, plus=True)],
        ["Месячная активность подключивших (R1)", bold(pct(th["decision"]["active_share"], 1)),
         pct(th["five_years"]["active_share"], 1), pct(G["base_values"]["active_share"], 1),
         pct(mg["active_share"], 0, plus=True)],
        ["Правило: доля активных во всей тестовой группе (u × R1), если ниже базы подключение",
         bold(pct(th["decision"]["active_users_share_of_test_group"], 2)),
         pct(th["five_years"]["active_users_share_of_test_group"], 2),
         pct(G["base_values"]["active_users_share_of_test_group"], 2),
         pct(mg["active_users_share_of_test_group"], 0, plus=True)],
        ["То же, если ниже базы активность",
         pct(th["decision"]["active_users_share_of_test_group_via_r1"], 2),
         pct(th["five_years"]["active_users_share_of_test_group_via_r1"], 2),
         pct(G["base_values"]["active_users_share_of_test_group"], 2),
         pct(mg["active_users_share_of_test_group_via_r1"], 0, plus=True)],
    ]))
    w("")
    w("Правило гейта 1: раскатываем календарь без кредита, если доля активных пользователей во всей тестовой "
      "группе к концу пилота не ниже " + bold(pct(th["decision"]["active_users_share_of_test_group"], 2)) + ", разрывов "
      "не больше, чем в контроле, и стоп-правила не сработали. Доход и переменные затраты почти пропорциональны "
      "числу активных: затраты на подключение и часть инфраструктуры зависят от числа подключивших. Поэтому порог "
      "произведения u × R1 немного зависит от того, какая величина ниже базы: "
      + pct(th["decision"]["active_users_share_of_test_group"], 2) + " через u и "
      + pct(th["decision"]["active_users_share_of_test_group_via_r1"], 2) + " через R1; если ниже базы обе, решает "
      "NPV вперёд, пересчитанный на обеих измеренных величинах. Запас базы над порогом — "
      + pct(mg["active_users_share_of_test_group"], 0) + " (через R1 — " + pct(mg["active_users_share_of_test_group_via_r1"], 0)
      + "): база выше порога, но не с большим запасом.")
    w("")
    outc = data["slide"]["gate"]["outcomes"]
    w("Плохой исход — два разных случая:")
    w("")
    w(table(["Исход", "Потеря до налога", "Когда", "Что её ограничивает"], [
        [outc[0]["outcome"], bold(mln(outc[0]["loss_pre_tax_mln_rub"])) + " (пессимистичный сценарий — "
         + mln(outc[0]["loss_pess_mln_rub"]) + ")", "гейт 1, месяц " + str(outc[0]["month"]), outc[0]["limited_by"]],
        [outc[1]["outcome"], bold(mln(outc[1]["loss_pre_tax_mln_rub"])) + " — " + outc[1]["loss_basis"]
         + " (к первому пересмотру — " + mln(outc[1]["loss_to_review1_mln_rub"]) + ", ко второму — "
         + mln(G["weak_effects_loss_to_review2_mln_rub"]) + "); NPV за 5 лет — " + mln(outc[1]["npv_5y_mln_rub"]),
         "месяц " + str(outc[1]["month"]) + " — после второго пересмотра (месяц "
         + str(c.data["reviews"]["review2_month"]) + ")", outc[1]["limited_by"]],
    ]))
    w("")
    w(weak_reviews_text(c) + " Это риск, который банк принимает на гейте 1: до раскатки его масштаб уточняют "
      "уровни банка (раздел " + str(SEC_PILOT) + ".7: отток, маржа клиента, держатели карт), сам эффект до раскатки "
      "не измерить. Размер постоянной контрольной группы меняет мощность проверки, а не убыток: при группе 20" + NB
      + "% NPV за 5 лет — " + mln(RW["holdout20"]["npv_5y_mln_rub"]) + ", наибольший убыток — "
      + mln(RW["holdout20"]["max_loss_pre_tax_mln_rub"]) + " (месяц " + str(RW["holdout20"]["max_loss_month"])
      + "), поэтому он — в рычагах и мощности (разделы " + str(SEC_SENS) + " и " + str(SEC_PILOT) + ".5).")
    w("")
    w("- **Активность — главный риск порога.** Пилот видит активность первых 12 недель, а модель берёт её на весь "
      "срок. Если она окажется как в пессимистичном сценарии — " + pct(G["low_activity"], 0) + " — NPV вперёд за "
      "горизонт решения " + mln(G["forward_npv_decision_low_activity_mln_rub"], plus=True) + ", за 5 лет — "
      + mln(G["forward_npv_60_low_activity_mln_rub"], plus=True) + ". Кривую активности на 6-м и 12-м месяце даёт "
      "наблюдение за тестовой группой после пилота.")
    w("- **Слабые эффекты гейт 1 не видит.** Пилот измеряет подключение и активность, а удержание, траты и потери "
      "по картам — только раскатка. Поэтому первый пересмотр раскатки (месяц " + str(b["pilot"]["review1_month"])
      + ") — без экономического стопа: на нём проверяются активность и опережающие индикаторы, а экономическое "
      "решение — на втором (месяц " + str(b["pilot"]["review2_month"]) + "), когда удержание видно на 24 месяцах.")
    w("- **Пилот как опцион — двумя числами.** PV затрат до гейта после налога — " + mln(-G["pv_to_gate_mln_rub"])
      + ". Если бы гейт 1 распознавал весь оптимистичный мир, включая эффекты, которые измеряет только раскатка "
      "(NPV вперёд " + mln(fw["opt"]["decision"], plus=True) + "), затраты до гейта окупались бы при вероятности "
      "такого исхода от " + pct(G["option_break_even_probability_full_world"], 1) + ". Гейт видит только "
      "подключение и активность: при оптимистичных u и R1 и базовых эффектах NPV вперёд — "
      + mln(G["forward_npv_decision_gate_visible_mln_rub"], plus=True) + ", и порог вероятности — "
      + pct(G["option_break_even_probability_gate_visible"], 1) + ".")
    w("")
    RV = data["reviews"]
    R2 = RV["review2"]
    w("**Пересмотры раскатки.** Первый (месяц " + str(RV["review1_month"]) + ") — без экономического стопа: "
      "удержание за 12 месяцев ещё не измерено (раздел " + str(SEC_PILOT) + ".5), проверяются кривая активности и "
      "опережающие индикаторы потерь. Второй (месяц " + str(RV["review2_month"]) + ") — экономическое решение: "
      "раскатка продолжается, если NPV вперёд с месяца " + str(RV["review2_month"] + 1) + " до месяца 60 не меньше "
      "нуля, а драйверы раскатки берутся по правилу «не опровергнут». Горизонт — до месяца 60, конца горизонта "
      "модели: после второго пересмотра это " + months(RV["months_after_review2_to_60"]) + ". 36 месяцев от "
      "пересмотра (до месяца " + str(RV["review2_month"] + 36) + ") модель не считает: годы 4–5 уже продлевают те "
      "же допущения, дальше команда их не продлевает. До месяца " + str(RV["decision_end_month"]) + " (горизонт "
      "решения " + code("dec_end") + ") — справочно.")
    w("")
    w(table(["Набор драйверов на втором пересмотре", "NPV вперёд с месяца " + str(RV["review2_month"] + 1)
             + " до 60, млн" + NB + "₽", "До месяца " + str(RV["decision_end_month"]) + " (справочно), млн" + NB + "₽"],
            [[typo(x["name"]), num(x["forward_npv_to_60_mln_rub"], 1, plus=True),
              num(x["forward_npv_to_dec_mln_rub"], 1, plus=True)] for x in R2["sets"]]))
    w("")
    w("**Что решает второй пересмотр.** Стоп — только если календарь не окупает свои текущие затраты. Без R5 и R8 "
      "NPV вперёд равен нулю при снижении оттока календарём " + code("dchurn") + " = "
      + pp(R2["threshold_dchurn_no_r5_r8"], 2) + " в год (база — " + pp(av("dchurn"), 0) + "), если нет и R11 — при "
      + pp(R2["threshold_dchurn_no_r5_r8_r11"], 2) + " в год. Убыток до пересмотра решение не возвращает: затраты раскатки "
      "к месяцу " + str(RV["review2_month"]) + " уже понесены. Поэтому второй пересмотр — не проверка окупаемости "
      "проекта, а защита от худшего: раскатка продолжается, пока календарь зарабатывает больше, чем стоит.")
    w("")
    ex = R2["not_refuted_example"]
    w("**Правило «не опровергнут» — пример на удержании (" + code("dchurn") + ").** Неопределённость базы — диапазон "
      "пессимистичного и оптимистичного значений как 90-процентный интервал: стандартная ошибка "
      + pp(ex["se_base"], 2) + " в год. Измерение раскатки — MDE " + pp(pw["churn_mde_rollout_active_pa_waves"], 2)
      + " в год с учётом волн, стандартная ошибка " + pp(ex["se_measured"], 2) + " в год. Если верхняя граница "
      "90-процентного интервала измерения ниже нуля, драйвер обнуляется; если нижняя выше нуля — берётся "
      "измеренное значение; иначе — среднее базы и измерения, взвешенное по точности, не меньше нуля. Измерения в "
      "таблице — доли базового значения, условно.")
    w("")
    w(table(["Измерение " + code("dchurn") + ", в год", "90-процентный интервал", "Вывод", code("dchurn")
             + " в решении", "NPV вперёд до 60, млн" + NB + "₽", "То же без R5 и R8"],
            [[pp(x["measured"], 2), pp(x["lower"], 2) + " … " + pp(x["upper"], 2), x["verdict"], pp(x["value"], 2),
              num(x["forward_npv_to_60_mln_rub"], 1, plus=True),
              num(x["forward_npv_to_60_no_r5_r8_mln_rub"], 1, plus=True)] for x in ex["rows"]]))
    w("")
    w("### %d.3. Гейт 2: кредит для всех — по объёму когорты каждого продукта" % SEC_PILOT)
    w("")
    g2 = c.G2
    w(table(["Показатель"] + [SCEN_RU[s] for s in SCEN], [
        ["Кредитная доля раскатки до гейта 2 (" + code("credit_share") + ")"] + [pct(g2[sc]["credit_share"], 0) for sc in SCEN],
        ["Просрочка 30+ на 3-м месяце: база «из рассылки» → граница «не хуже»"] + [
            pct(g2[sc]["dpd30_base"], 1) + " → " + pct(g2[sc]["dpd30_max"], 2) for sc in SCEN],
        ["Нужно выдач в когорте каждого продукта (" + code("cohort_n") + ")"] + [num(g2[sc]["cohort_needed"], 0) for sc in SCEN],
        ["«Мостик»: когорта набрана, месяц"] + [gm(g2[sc]["bridge"]["cohort_month"]) for sc in SCEN],
        [bold("«Мостик»: гейт 2, месяц (" + code("m_monet") + ")")] + [
            bold(gm(g2[sc]["bridge"]["gate_month"])) for sc in SCEN],
        ["Рассрочка к крупному платежу и из расчёта покупки: когорта набрана, месяц"] + [
            gm(g2[sc]["installment"]["cohort_month"]) for sc in SCEN],
        [bold("Рассрочка: гейт 2, месяц (" + code("m_monet_inst") + ")")] + [
            bold(gm(g2[sc]["installment"]["gate_month"])) for sc in SCEN],
        ["Карта из расчёта покупки: " + num(av("cohort_cards"), 0) + " карт для вывода о погашении по плану ("
         + code("cohort_cards") + "), месяц"] + [gm(g2[sc]["purchase_card"]["cards_month"]) for sc in SCEN],
        ["Карта: когорта готова к выводу (6 месяцев жизни и месяц на решение), месяц"] + [
            gm(g2[sc]["purchase_card"]["cohort_ready_month"]) for sc in SCEN],
        ["Карта: вклад портфеля — маржа банка на карту (" + code("card_margin") + ")"] + [
            rub(g2[sc]["purchase_card"]["card_margin_rub"], 0) for sc in SCEN],
        [bold("Карта: гейт 2, месяц (" + code("m_monet_card") + ")")] + [
            bold(card_gate(g2[sc]["purchase_card"])) for sc in SCEN],
        ["Выдач «мостика» до его гейта 2"] + [num(g2[sc]["bridge"]["issues_before_gate2"], 0) for sc in SCEN],
        ["Выдач рассрочки до её гейта 2"] + [num(g2[sc]["installment"]["issues_before_gate2"], 0) for sc in SCEN],
        ["Карт у кредитной доли до гейта 2 карты (если он не наступает — за 60 месяцев)"] + [
            num(g2[sc]["purchase_card"]["cards_before_gate2"], 0) for sc in SCEN],
    ]))
    w("")
    w("Гейт 2 — решение риск-подразделения по каждому продукту отдельно: просрочка 30+ на 3-м месяце и 90+ на 6-м "
      "месяце жизни не хуже когорты того же продукта «из рассылки» с запасом " + pct(av("cohort_margin"), 0)
      + " базового уровня, вклад портфеля больше нуля (B14), каннибализация не выше 0,5 (B15); у карты из расчёта "
      "покупки — ещё погашение по плану (SC15). Рост кредитных выдач и конверсия — диагностика, а не условие. Объём "
      "когорты — для проверки «не хуже» с односторонней значимостью 5" + NB + "% и мощностью 80" + NB + "%: "
      "рассрочек выдают в разы реже «мостиков», поэтому её когорта набирается дольше, и риск рассрочки по риску "
      "«мостиков» не оцениваем. Месяц гейта — набор когорты + 6 месяцев жизни + месяц на решение. В "
      "пессимистичном сценарии когорты не набираются за 5 лет, и кредит для всех в горизонте модели не "
      "включается: кредит — малая доля дохода, экономика календаря от него не зависит.")
    w("")
    pcb = g2b["purchase_card"]
    exc = pcb["exception_for_all"]
    if card_gate(pcb) == "не наступает":
        w("**Карта: гейт 2 не наступает, пока маржа карты " + code("card_margin") + " не больше нуля.** Условие "
          "«вклад портфеля больше нуля» карта по входам модели не проходит: " + code("card_margin") + " = "
          + rub(pcb["card_margin_rub"], 0) + " в базе и " + rub(g2["opt"]["purchase_card"]["card_margin_rub"], 0)
          + " в оптимистичном сценарии. Поэтому " + code("m_monet_card") + " = ЕСЛИ(" + code("card_margin")
          + " > 0; когорта готова; за горизонтом), и карту в расчёте покупки видит только кредитная доля раскатки. "
          "Давать карту всем как вариант для клиента при убытке банку — исключение из условия гейта 2: если банк "
          "его выберет, его записывает паспорт пилота. Цена исключения — карта всем с месяца " + str(exc["month"])
          + ": " + dlt(exc["npv_5y_delta_mln_rub"], 2) + NB + "млн" + NB + "₽ к NPV за 5 лет и "
          + dlt(exc["npv_3y_delta_mln_rub"], 2) + NB + "млн" + NB + "₽ к NPV за 3 года.")
        w("")
    w("### %d.4. Ячейка «сценарии вкл»" % SEC_PILOT)
    w("")
    w("Внутри тестовой группы — вторая случайная разбивка: " + num(Pl["base"]["scenario_cell"]["clients"], 0)
      + " клиентов «сценарии вкл» и столько же «сценарии выкл»; новых клиентов и недель она не требует. Эффект "
      "сценариев — разница ячеек. Экспозиция — 70 дней основной фазы и половина 14 дней разгона, ≈ "
      + num(cell["exposure_months"], 2) + NB + "мес. На раскатке ячейки продолжаются до месяца " + cells_end
      + " включительно (первый месяц без ячеек — " + str(b["pilot"]["scenario_cells_end_month"]) + "). После ячеек "
      "остальные сценарии видят все, а удержание от сценария выплаты сохраняется, только если сценарий выплаты "
      "получают все (" + code("pay_on") + "; в базе — " + ("да" if av("pay_on") else "нет") + ").")
    w("")
    cell_rows = [
        ("clients", "Клиентов в ячейке «сценарии вкл»", lambda x: num(x, 0)),
        ("active", "Активные пользователи календаря в ячейке", lambda x: num(x, 0)),
        ("payday_shows", "Показов карточки «можно отложить» за пилот", lambda x: num(x, 0)),
        ("transfers", "Переводов на накопительный счёт за пилот", lambda x: num(x, 0)),
        ("balance_per_active", "Прирост остатков на активного пользователя, установившийся режим", lambda x: rub(x, 0)),
        ("balance_cell_mln_rub", "Прирост остатков по ячейке", lambda x: mln(x, 2)),
        ("balance_itt_per_client", "То же на клиента ячейки по ITT (метрика SC12)", lambda x: rub(x, 0)),
        ("client_interest", "Проценты клиентам ячейки на отложенном за пилот", lambda x: rub(x, 0)),
        ("purchase_calcs", "Расчётов «Планирую покупку» за пилот", lambda x: num(x, 0)),
        ("credit_issues", "Выдач карт и рассрочек из расчёта покупки за пилот", lambda x: num(x, 1)),
        ("cost_before_scale_mln_rub", "Затраты сценарного канала до начала раскатки", lambda x: mln(x, 1)),
        ("cost_pilot_phase_mln_rub", "из них с начала пилота до раскатки", lambda x: mln(x, 1)),
        ("rev_pilot_phase_mln_rub", "Доход сценарного канала с начала пилота до раскатки", lambda x: mln(x, 2)),
    ]
    rows = [[name] + [f(Pl[sc]["scenario_cell"][key]) for sc in SCEN] for key, name, f in cell_rows]
    w(table(["Показатель"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    w("Ячейка измеряет показы, переводы и прирост остатков на сберегательных продуктах. Долю новых денег она не "
      "измерит (раздел " + str(SEC_PILOT) + ".5), кредитные варианты расчёта покупки — тоже: около "
      + num(cell["credit_issues"], 0) + " " + plural(cell["credit_issues"], "выдачи", "выдач", "выдач")
      + " за пилот. Удержание от сценариев (R11) и долю новых денег измеряет раскатка по ячейкам «вкл / выкл».")
    w("")
    g = sn["grid_scenario_channel_npv_3y_mln_rub"]
    w("Сетка: вклад сценарного канала в NPV за 3 года, млн" + NB + "₽ — доля новых денег в остатках (строки) × "
      "перевод после карточки выплаты (столбцы), остальное — база; при доле новых денег не ниже порога "
      + code("pay_be_new") + " сценарий выплаты после ячеек получают все.")
    w("")
    rows = []
    for i, n_ in enumerate(g["new_money_share"]):
        rows.append([bold(pct(n_, 0))] + [num(x, 1) for x in g["values"][i]])
    w(table(["Новые деньги \\ перевод"] + [pct(cv_, 0) for cv_ in g["payday_conversion"]], rows))
    w("")
    w("### %d.5. Мощность проверки: что измерит пилот, а что — раскатка" % SEC_PILOT)
    w("")
    w("Минимальный измеримый эффект (MDE) = 2,8 × σ × √(1/n₁ + 1/n₂): двусторонняя значимость 5" + NB + "%, "
      "мощность 80" + NB + "%. Мощность при эффекте базы — Φ(2,8 × эффект / MDE − 1,96), вероятность, что нижняя "
      "граница 90-процентного интервала выше нуля, — Φ(2,8 × эффект / MDE − 1,645). Эффект по ITT — разница на всю "
      "группу, включая неподключившихся. На раскатке календарь получают волнами за " + months(av("ramp")) + ": за "
      "окно контрольной группы клиент вне её в среднем видит календарь " + pct(pw["wave_factor"], 1) + " срока (за "
      "первые " + months(av("review1")) + " — " + pct(pw["wave_factor_12"], 1) + "), и эффект по ITT на столько же "
      "меньше. Без поправок на стратификацию и CUPED: с ними MDE ниже, но не в разы. Базовый сценарий.")
    w("")
    w(table(["Проверка", "Эффект по ITT", "MDE", "Мощность", "Нижняя граница выше нуля", "Вывод"], [
        ["Отток (R4) в пилоте, окно " + num(av("churn_obs"), 0) + NB + "мес.", pct(pw["churn_itt_pilot"], 3),
         pct(pw["churn_mde_pilot"], 3), "—", "—",
         "на активного: MDE " + pp(pw["churn_mde_pilot_active_pa"], 2) + " в год при эффекте "
         + pp(av("dchurn"), 0) + " — пилот не измерит"],
        ["Отток (R4) на раскатке против контрольной группы, " + num(av("holdout_months"), 0) + NB + "мес. с учётом волн",
         pct(pw["churn_itt_rollout_waves"], 3), pct(pw["churn_mde_rollout"], 3), bold(pct(pw["power_r4"], 0)),
         pct(pw["lb_r4"], 0),
         "на активного: MDE " + pp(pw["churn_mde_rollout_active_pa_waves"], 2) + " в год при эффекте "
         + pp(av("dchurn"), 0) + "; при группе 20" + NB + "% — " + pp(c.data["levers_measurement"]["holdout20_churn_mde_active_pa_waves"], 2)
         + " и мощность " + pct(c.data["levers_measurement"]["holdout20_power_retention"], 0)],
        ["То же на первом пересмотре (" + months(av("review1")) + " раскатки)", pct(pw["churn_itt_12"], 3),
         pct(pw["churn_mde_12"], 3), pct(pw["power_r4_12"], 0), pct(pw["lb_r4_12"], 0),
         "вывод об удержании на первом пересмотре преждевременен"],
        ["Удержание от сценариев (R11): ячейки «вкл − выкл»", pct(pw["r11_itt"], 3), pct(pw["r11_mde"], 3),
         pct(pw["power_r11"], 0), pct(pw["lb_r11"], 0), "отдельно не измерить"],
        ["R4 + R11 против контрольной группы", pct(pw["r4r11_itt"], 3), pct(pw["churn_mde_rollout"], 3),
         pct(pw["power_r4r11"], 0), pct(pw["lb_r4r11"], 0), "удержание от сценариев — только вместе с R4"],
        ["Траты по карте (R5) на раскатке, доля трат", pct(pw["spend_itt_rollout_waves"], 3),
         pct(pw["spend_mde_rollout"], 3), pct(pw["power_r5"], 0), pct(pw["lb_r5"], 0),
         "при разбросе трат " + code("spend_cv") + " = " + num(av("spend_cv"), 1) + " (условно) остаётся допущением; "
         "на втором пересмотре — правило «не опровергнут» (раздел " + str(SEC_PILOT) + ".2): R5 обнуляется, только "
         "если верхняя граница 90-процентного интервала ниже нуля"],
        ["Траты по карте (R5) в пилоте", pct(pw["spend_itt_pilot"], 3), pct(pw["spend_mde_pilot"], 3), "—", "—",
         "пилот не измерит"],
        ["Доля новых денег (" + code("pay_new") + "): прирост всех остатков на клиента",
         rub(pw["newmoney_effect_rollout"], 0), "ловится при σ ≤ " + rub(pw["newmoney_sigma_rollout_cells"], 0)
         + " по ячейкам «вкл − выкл» с учётом волн (SC19), против постоянной контрольной группы — при σ ≤ "
         + rub(pw["newmoney_sigma_rollout_holdout"], 0) + " (ячейка пилота — " + rub(pw["newmoney_sigma_cell"], 0)
         + ")", "—", "—",
         "разброс остатков даёт банк до старта; прямой индикатор — переводы на свои счета в других банках"],
        ["Потери по кредитным картам (R8), доля потерь группы", pct(pw["loss_itt_rollout"], 3), "—", "—", "—",
         "по самим потерям не измерить (видны на MOB 12 и дальше): оценка — модель риска банка по опережающим "
         "индикаторам, её мощность банк считает до пилота"],
    ]))
    w("")
    w("Итог. " + rollout_proof_text(c, "драйверы раскатки (R4, R5, R8, R11)"))
    w("")
    w("### %d.6. Что проверит пилот, что — раскатка и данные банка" % SEC_PILOT)
    w("")
    w(table(["Драйвер модели", "Величины", "Где проверяем", "Доля в доходе за 3 года", "Метрики"],
            [[x["driver"], x["codes"], typo(x["where"]),
              "—" if x["revenue_share_3y"] is None else pct(x["revenue_share_3y"], 1),
              typo(x["metrics"])] for x in data["pilot_checks"]]))
    w("")
    w("Доля в доходе — вклад драйверов в NPV дохода и экономии за 3 года; у драйверов с отрицательным вкладом она "
      "со знаком минус.")
    w("")
    w("### %d.7. Что нужно от банка до пилота" % SEC_PILOT)
    w("")
    w(table(["Данные", "Величины", "На что влияет"],
            [[x["data"], x["codes"], x["affects"]] for x in data["bank_data_requests"]]))
    w("")

    # ------------------------------------------------------------ 9. Допущения
    w("## %d. Допущения" % SEC_ASSUME)
    w("")
    w("Входные величины по сценариям: пессимистичный / базовый / оптимистичный. Расчётные величины — формулы "
      "листа «Допущения» книги; их значения в базе — строкой под таблицей группы. Статусы: «источник» — открытая "
      "страница, проверенная в дату из раздела " + str(SEC_SRC) + "; «источник-прокси» — значение из открытого "
      "источника, перенесённое на банк-партнёр или на близкий показатель (перенос — допущение, оно названо в "
      "обосновании); «допущение» и «оценка команды» — оценки команды с обоснованием; «гипотеза пилота» — проверяет "
      "пилот; «гипотеза раскатки» — проверяет раскатка с постоянной контрольной группой или данные банка; «правило "
      "продукта» и «методика» — решения по дизайну.")
    w("")
    groups = []
    for a in data["assumptions"]:
        if a["group"] not in groups:
            groups.append(a["group"])
    SRC = c.SRC
    for gname in groups:
        rows = []
        calc = []
        for a in data["assumptions"]:
            if a["group"] != gname:
                continue
            if a["status"] == "расчёт":
                calc.append(a)
                continue
            v = a["values"]
            if v["pess"] == v["base"] == v["opt"]:
                vals = fmt_value(v["base"], a["excel_format"])
            else:
                vals = " / ".join(fmt_value(v[s], a["excel_format"]) for s in SCEN)
            src = typo(a["source"])
            if a["url"]:
                src += " — [" + typo(SRC[a["src"]]["title"]) + "](" + a["url"] + ")"
            rows.append([a["code"], typo(a["name"]) + ", " + typo(a["unit"]), vals, a["status"], src])
        w(bold(gname))
        w("")
        if rows:
            w(table(["Код", "Величина", "Значение", "Статус", "Источник или обоснование"], rows))
            w("")
        if calc:
            w("Расчётные величины, база: " + "; ".join(
                a["code"] + " " + typo(lower_first(a["name"])) + " — "
                + fmt_value(a["values"]["base"], a["excel_format"])
                + ("" if a["excel_format"].endswith("%") else NB + typo(a["unit"])) for a in calc) + ".")
            w("")

    # ------------------------------------------------------------ 10. Не включено
    w("## %d. Что не включено в модель" % SEC_NOT)
    w("")
    for item in data["not_included"]:
        w("- " + typo(item))
    w("")

    # ------------------------------------------------------------ 11. Источники
    w("## %d. Источники" % SEC_SRC)
    w("")
    w("Все ссылки открыты и проверены; дата проверки — у каждого источника.")
    w("")
    for i, s in enumerate(data["sources"], 1):
        w("%d. [%s](%s) — %s; проверено %s." % (i, typo(s["title"]), s["url"], typo(", ".join(s["used_in"])),
                                                s["checked"]))
    w("")
    return "\n".join(out)


def render_brief(data):
    """Одна страница для внешнего читателя: те же числа, что в finmodel.md."""
    c = Ctx(data)
    S, b, G, L, be = c.S, c.b, c.G, c.L, c.be
    av = c.av
    sm = c.sm
    U = c.U["base"]
    g2b = c.G2["base"]
    cv = b["client_value_rub_per_active_user_year"]
    out = []
    w = out.append
    w("# Финансовая модель — кратко")
    w("")
    w("MVP v3 · ноябрь 2026 · команда проекта. Полная версия — finmodel.md, формулы — книга finmodel.xlsx, числа — "
      "finmodel-data.json. Источники проверены 22–24 ноября 2026.")
    w("")
    w(bold("Проверить идею стоит " + mln(G["pilot_price_mln_rub"])) + " — затраты до гейта 1 в месяце "
      + str(b["pilot"]["gate_month"]) + ". В 2029 году календарь безубыточен уже при подключении "
      + pct(U["break_even_connection_share"], 1) + " зарплатных MAU; NPV за 5 лет выходит в плюс при "
      + pct(be["connection_share_npv5_zero"], 1) + " (в базе — " + pct(av("conn_share"), 0) + "). В базе NPV за 5 лет — "
      + mln(b["npv_5y_mln_rub"], plus=True) + ", простая окупаемость — " + payback(b["payback_month"]) + ".")
    w("")
    w(bold("Ценность для клиента — " + rub(cv["net"]) + " в год") + " на активного пользователя: нехватку до "
      "зарплаты видно заранее, а заём МФО на " + rub(av("bridge_amt")) + " на " + num(av("bridge_days"), 0) + NB
      + "дней обошёлся бы в " + rub(av("mfo_cost")) + ".")
    w("")
    w("Взгляд банка из топ-10 (" + num(av("mau"), 0) + NB + "млн MAU онлайн-банка, " + num(av("salary_mau"), 2) + NB
      + "млн зарплатных клиентов), в приложении которого работает календарь. NPV — поток после налога на прибыль "
      + pct(c.meta["tax_rate"], 0) + " по ставке " + pct(c.meta["discount_rate"], 1) + "; P&L, ROI и цена пилота — до "
      "налога; окупаемость — простая, если не сказано иное.")
    w("")
    w(table(["Показатель", "Значение"], headline_rows(c)))
    w("")
    w("## Сценарии")
    w("")
    rows = [
        ["NPV за 3 года, после налога"] + [mln(S[sc]["npv_3y_mln_rub"], plus=True) for sc in SCEN] + [
            mln(L["npv_3y_mln_rub"], plus=True)],
        ["NPV за 5 лет, после налога"] + [mln(S[sc]["npv_5y_mln_rub"], plus=True) for sc in SCEN] + [
            mln(L["npv_5y_mln_rub"], plus=True)],
        ["ROI за 3 года, до налога"] + [pct(S[sc]["roi_3y"], 1) for sc in SCEN] + [pct(L["roi_3y"], 1)],
        ["Простая окупаемость, месяц"] + [payback_short(S[sc]["payback_month"]) for sc in SCEN] + [
            payback_short(L["payback_month"])],
        ["Цена пилота: остановка на гейте 1, до налога"] + [
            mln(S[sc]["pilot"]["loss_if_stopped_at_gate_mln_rub"]) for sc in SCEN] + ["—"],
        ["NPV вперёд от гейта 1 за 3 года от начала раскатки"] + [
            mln(G["forward_npv_mln_rub"][sc]["decision"], plus=True) for sc in SCEN] + [
            mln(G["forward_npv_mln_rub"]["leader"]["decision"], plus=True)],
    ]
    w(table(["Показатель", SCEN_RU["pess"], SCEN_RU["base"], SCEN_RU["opt"], "Банк-лидер"], rows))
    w("")
    w("Банк-лидер — оценка масштаба при ИТ банка × " + num(av("leader_it_mult"), 1) + " и постоянной инфраструктуре × "
      + num(av("leader_infra_mult"), 2) + " (условно); NPV за 3 года обнуляется при росте всех затрат на "
      + pct(L["cost_margin_3y"], 0) + ".")
    w("")
    w("## Что проверяет пилот, а что — раскатка")
    w("")
    w("- **Пилот** (" + num(b["pilot"]["clients"], 0) + " клиентов, 12 недель): подключение, активность, конверсии "
      "сценариев, кредитные конверсии и ранний риск — вход в правило гейта 1.")
    w("- **Что измерит раскатка.** Удержание, траты по карте и потери по кредитным картам — "
      + pct(sm["rollout_drivers_share_of_revenue_npv_3y"], 1) + " дохода за 3 года — пилот не измерит. "
      + rollout_proof_text(c)
      + " Без R5 и R8 NPV за 3 года — " + mln(sm["npv_without_interchange_and_losses_3y_mln_rub"]) + ", только на "
      "том, что измеряет пилот, — " + mln(sm["npv_pilot_measured_only_3y_mln_rub"]) + ".")
    w("- **Плохой исход — два случая.** Подключение и активность ниже порога — стоп на гейте 1, потеря "
      + mln(G["pilot_price_mln_rub"]) + " до налога. Подключение в норме, эффекты слабые — гейт 1 пройден. "
      + weak_reviews_text(c) + " Это риск, который банк принимает на гейте 1.")
    w("- **Гейт 2** — кредит для всех по каждому продукту, когда его когорта наберёт " + issues(g2b["cohort_needed"])
      + ", проживёт 6 месяцев и вклад портфеля будет больше нуля: «мостик» — месяц " + gm(g2b["bridge"]["gate_month"])
      + ", рассрочка — " + gm(g2b["installment"]["gate_month"]) + ", карта из расчёта покупки — "
      + ("не наступает: её маржа (" + rub(g2b["purchase_card"]["card_margin_rub"], 0) + " на карту) не больше нуля"
         if card_gate(g2b["purchase_card"]) == "не наступает" else "месяц " + gm(g2b["purchase_card"]["gate_month"]))
      + ". Кредит — " + pct(sm["credit_share_of_revenue_npv_3y"], 1) + " дохода; рост выдач — не условие успеха.")
    w("- **Данные банка до пилота:** MAU мобильного приложения (в источнике " + num(av("mau"), 0) + NB + "млн — "
      "онлайн-банк без указания канала; NPV за 5 лет = 0 при " + num(sm["mau_app_npv5_zero_mln"], 1) + NB + "млн), "
      "отток и маржа зарплатного клиента, доля и долг держателей карт, стоимость риска, FTP и ставка "
      "накопительного счёта, мощность модели риска банка по опережающим индикаторам.")
    w("")
    w("## Рычаги банка")
    w("")
    rows = [[typo(x["name"]), x["who"], dlt(x["delta_npv_3y_mln_rub"]) + NB + "млн" + NB + "₽",
             dlt(x["delta_npv_5y_mln_rub"]) + NB + "млн" + NB + "₽"] for x in data["levers"]]
    w(table(["Рычаг", "Кто решает", "Δ NPV за 3 года", "Δ NPV за 5 лет"], rows))
    w("")
    w("Принцип «аккуратно» в деньгах: кредит — только при прогнозе нехватки или крупного платежа, с суммой, сроком "
      "и ценой в рублях, рядом с бесплатной альтернативой; доход — инкрементальный, тест против контроля, за "
      "вычетом фондирования, риска, капитала и каннибализации. Данные импортированных выписок без отдельного "
      "согласия на кредитные решения не влияют и кредитное предложение не увеличивают.")
    w("")
    return "\n".join(out)
