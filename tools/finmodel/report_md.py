# -*- coding: utf-8 -*-
"""Текст finmodel.md из finmodel-data.json.

Все числа отчёта берутся из JSON, поэтому текст и данные не расходятся:
проверка сравнивает файл с результатом render(json).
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
       ("contact_center", "R9", "Экономия: обращения в контакт-центр")]
COST = [("product_team", "C1", "Команда продукта"),
        ("bank_it_integration", "C2", "ИТ банка: интеграции"),
        ("infrastructure", "C3", "Инфраструктура в контуре банка"),
        ("support", "C4", "Поддержка"),
        ("legal_and_security_review", "C5", "Юридическая и ИБ-проверка"),
        ("in_app_marketing", "C6", "Маркетинг в приложении")]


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
    return None if x is None else num(x * 100, d, plus) + NB + "%"


def rub(x, d=0):
    return num(x, d) + NB + "₽"


def pp(x, d=1):
    return num(x * 100, d) + NB + "п." + NB + "п."


def month_name(m):
    return "%s %d" % (MONTHS_RU[(m - 1) % 12], 2027 + (m - 1) // 12)


def payback(m):
    return "более 60 месяцев" if m is None else "месяц %d (%s)" % (m, month_name(m))


def payback_short(m):
    return "более 60" if m is None else "%d" % m


def typo(s):
    """Типографика для текстов допущений: неразрывные пробелы."""
    if not s:
        return ""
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


def render(data):
    S = data["scenarios"]
    b = S["base"]
    sm = data["summary"]
    sn = data["sensitivity"]
    be = sn["break_even"]
    L = data["leader_scale"]
    A = {a["key"]: a for a in data["assumptions"]}
    disc = data["meta"]["discount_rate"]
    conn0 = A["conn_share"]["values"]["base"]
    out = []
    w = out.append

    w("# Финансовая модель Финкалендаря")
    w("")
    w("Взгляд банка, в приложении которого работает календарь. MVP v3 · ноябрь 2026 · команда проекта. "
      "Внешние данные проверены " + data["meta"]["checked"] + ". Формулы — в книге Excel finmodel.xlsx, "
      "все числа отчёта — в finmodel-data.json; книга, данные и этот текст сверены пересчётом.")
    w("")
    w("Результаты модели условные: они считаются на допущениях, и у каждого допущения в разделе 8 указан "
      "статус — источник, допущение команды или гипотеза пилота.")
    w("")
    w("## Главное")
    w("")
    w("Базовый сценарий, банк из топ-10: 27" + NB + "млн MAU, из них 9,72" + NB + "млн — зарплатные клиенты "
      "(оценка рынка, сценарий 2). Годы 2027–2029, до налога на прибыль.")
    w("")
    rows = [
        ["NPV за 3 года при ставке " + pct(disc, 1),
         "**" + mln(b["npv_3y_mln_rub"]) + "**; ROI за 3 года — " + pct(b["roi_3y"], 1)],
        ["Срок окупаемости",
         "**" + payback(b["payback_month"]) + "**; NPV за 5 лет — " + mln(b["npv_5y_mln_rub"])],
        ["Цена проверки гипотезы",
         "**" + mln(b["pilot"]["loss_if_stopped_at_gate_mln_rub"]) + "**, если остановиться на гейте пилота; "
         + mln(b["pilot"]["loss_if_not_scaled_after_cohort_mln_rub"]) + " — если отказаться от раскатки после "
         "наблюдения кредитной когорты"],
        ["Когда окупается за 3 года",
         "при подключении **" + pct(be["connection_share_npv3_zero"], 1) + "** зарплатных MAU вместо "
         + pct(conn0, 0) + " или при эффектах в " + num(be["effect_multiplier_npv3_zero"], 2)
         + " раза выше базовых; годовая безубыточность 2029 года — при подключении "
         + pct(be["connection_share_annual_break_even_2029"], 1)],
        ["Масштаб",
         "у банка-лидера при тех же допущениях NPV за 3 года — **" + mln(L["npv_3y_mln_rub"], plus=True)
         + "**, окупаемость — " + payback(L["payback_month"])],
    ]
    w(table(["Показатель", "Значение"], rows))
    w("")
    w("Что из этого следует:")
    w("")
    cm = be["credit_conversion_multiplier_npv3_zero"]
    if cm is not None and cm > 1.5:
        w("- **Окупаемость держится на масштабе и удержании, а не на кредите.** Чтобы кредит один окупил проект "
          "за 3 года, конверсия в «мостик» и рассрочку должна вырасти в " + num(cm, 1) + " раза. Правило "
          "«аккуратно» такого не допускает, и модель так не считает: кредит — только при прогнозе нехватки или "
          "крупного платежа, рядом с бесплатной альтернативой.")
    if b["npv_3y_mln_rub"] < 0:
        w("- **За 3 года базовый NPV отрицательный: раскатка начинается только в месяце "
          + str(b["pilot"]["scale_start_month"]) + ".** Сначала пилот и 6 месяцев наблюдения кредитной когорты: "
          "кредитные офферы получают все клиенты только после проверки риска.")
    y3 = b["profit_by_year_mln_rub"][2]
    w("- **Третий год " + ("уже прибыльный" if y3 > 0 else "ещё убыточный") + ": " + mln(y3, plus=True)
      + ".** В 2029 году на активного пользователя календаря приходится "
      + rub(b["unit_economics_2029_rub_per_active_user"]["revenue_total"]) + " дохода и экономии банка и "
      + rub(b["unit_economics_2029_rub_per_active_user"]["profit"]) + " прибыли в год.")
    top = [row["name"].split(" (")[0] for row in sn["tornado"][:3]]
    top = [t[0].lower() + t[1:] for t in top]
    pess_loss3 = -S["pess"]["totals_3y_mln_rub"]["profit"]
    w("- **Главную неопределённость снимает пилот.** Сильнее всего на NPV влияют " + top[0] + ", " + top[1]
      + " и " + top[2] + " (раздел 6) — их измеряют пилот и наблюдение кредитной когорты. Если результаты "
      "окажутся на уровне пессимистичного сценария, банк останавливается на гейте и теряет "
      + mln(S["pess"]["pilot"]["loss_if_stopped_at_gate_mln_rub"]) + ", а не " + mln(pess_loss3)
      + " убытка за 3 года при раскатке.")
    w("")

    # 1. Структура
    w("## 1. Как устроена модель")
    w("")
    w("- **Взгляд и горизонт.** Банк, в приложении которого работает календарь. Помесячный расчёт с января 2027: "
      "P&L, ROI и NPV — за 36 месяцев, срок окупаемости ищем на 60 месяцах (годы 4–5 — продление тех же "
      "допущений, без новых). Денежный поток — до налога на прибыль, без остаточной стоимости после 3-го года.")
    w("- **Дисконтирование.** Ставка " + pct(disc, 1) + " годовых — рентабельность капитала банковского "
      "сектора в сентябре 2026 года (Банк России); помесячно — (1 + ставка)^(1/12) − 1.")
    w("- **Охват.** Зарплатные MAU × доля, которой доступен календарь (тестовая группа пилота, затем "
      "раскатка волнами) × доля подключивших × доля активных. Пилот: " + num(b["pilot"]["clients"], 0)
      + " клиентов, тест и контроль поровну.")
    w("- **Сроки базового сценария.** MVP на данных банка — месяцы 1–4; пилот — 12 недель с месяца "
      + str(b["pilot"]["start_month"]) + "; гейт — месяц " + str(b["pilot"]["gate_month"])
      + "; наблюдение кредитной когорты до 6-го месяца жизни кредитов; раскатка на всех зарплатных клиентов — "
      "с месяца " + str(b["pilot"]["scale_start_month"]) + " за " + num(A["ramp"]["values"]["base"], 0)
      + " месяцев. Кредитные и партнёрские офферы для всех — не раньше раскатки и не раньше 6-го месяца жизни "
      "кредитов пилота.")
    w("- **Инкрементальность.** Каждый драйвер — разница «тест − контроль», а не доход отдельного оффера. "
      "Кредитный доход — за вычетом фондирования (FTP ≈ ключевая ставка), стоимости риска и каннибализации "
      "K = 1 − ΔП / П_кал (в базе — на пороге решения о монетизации, K = 0,5). Накопления — с учётом того, что "
      "часть денег просто переложена с текущего счёта.")
    w("- **Без двойного счёта.** Удержание (R4) — только базовая маржа удержанного зарплатного клиента, без "
      "эффектов календаря: кредит, остатки и траты этого клиента уже посчитаны в своих драйверах. Раннее "
      "взыскание (R7) — операционные затраты, потери по кредитным картам (R8) — ожидаемые потери портфеля: "
      "это разные статьи. Кредитная маржа (R1, R2) считается после стоимости риска, поэтому в R8 рассрочки "
      "и «мостики» из календаря не входят.")
    w("- **Возможности MVP v3.** Категории трат по MCC персонализируют кешбэк и партнёрские офферы. Импорт "
      "выписки другого банка уточняет прогноз нехватки и момент оффера: множитель к кредитным, накопительным и "
      "партнёрским драйверам. Данные выписок не влияют на кредитные решения без отдельного согласия клиента, "
      "поэтому дохода от скоринга по выпискам в модели нет.")
    w("")
    w(table(["Код", "Драйвер ценности для банка", "Как считаем"], [
        ["R1", "Кредит: «мостик» до выплаты", "активные с предодобрением × прогноз нехватки × конверсия × (сумма × спред × срок − ожидаемые потери) × (1 − K)"],
        ["R2", "Кредит: рассрочка крупного платежа", "активные с крупным платежом и предодобрением × конверсия × переплата × (спред − стоимость риска) / ставка × (1 − K)"],
        ["R3", "Накопительные цели", "остатки целей × (доля новых денег × маржа к FTP − доля переложенных × ставка цели); при нынешних ставках отрицательна"],
        ["R4", "Удержание зарплатных клиентов", "накопленные удержанные клиенты × маржа зарплатного клиента; удержанные уходят дальше с обычным оттоком"],
        ["R5", "Траты по карте банка", "активные × траты × прирост (календарь + кешбэк по MCC) × (межбанковское вознаграждение − кешбэк); только после пилота"],
        ["R6", "Партнёрские офферы", "показы × CTR × множитель MCC × оформления × вознаграждение × доля новых; только после договоров"],
        ["R7–R9", "Экономия", "раннее взыскание, ожидаемые потери по кредитным картам, обращения в контакт-центр — у активных пользователей"],
    ]))
    w("")
    w("Затраты: команда продукта (FTE × полная стоимость с взносами и накладными), ИТ банка на интеграциях, "
      "инфраструктура в контуре банка (постоянная и на подключённого клиента), поддержка, юридическая и "
      "ИБ-проверка, маркетинг в приложении.")
    w("")

    # 2. Сценарии
    w("## 2. Сценарии")
    w("")
    lag = S["pess"]["key_inputs"]["m_scale"] - S["base"]["key_inputs"]["m_scale"]
    w("Сценарий меняет сразу все входные величины. Пессимистичный — эффекты на нижней границе и раскатка на "
      + num(lag, 0) + NB + "мес. позже; оптимистичный — цели пилота достигнуты, календарь без кредитных офферов "
      "раскатывается сразу после гейта. Банк, у которого результаты пилота на уровне пессимистичного сценария "
      "или хуже, останавливает проект на гейте.")
    w("")
    rows = []

    def ki(key, fmtf):
        return [fmtf(S[sc]["key_inputs"][key]) for sc in SCEN]
    rows.append(["Доля подключивших календарь (Б4)"] + ki("conn_share", lambda x: pct(x, 0)))
    rows.append(["Доля активных среди подключивших (Б5)"] + ki("active_share", lambda x: pct(x, 0)))
    rows.append(["Начало раскатки, месяц (С2)"] + ki("m_scale", lambda x: num(x, 0)))
    rows.append(["Снижение оттока зарплатных клиентов (У2)"] + ki("dchurn", lambda x: pp(x, 1)))
    rows.append(["Маржа зарплатного клиента в год (У3)"] + ki("client_margin", rub))
    rows.append(["Прирост трат по карте: календарь + MCC (Т2 + Т3)"] + [
        pct(S[sc]["key_inputs"]["uplift_cal"] + S[sc]["key_inputs"]["uplift_mcc"], 1) for sc in SCEN])
    rows.append(["Снижение потерь по кредитным картам (Э8)"] + ki("loss_red", lambda x: pct(x, 1)))
    rows.append(["Каннибализация кредитного дохода K (К18)"] + ki("cannib", lambda x: num(x, 1)))
    rows.append(["Активные пользователи в 2029 году, в среднем"] + [
        num(S[sc]["active_users_avg_by_year"][2] / 1000, 1) + NB + "тыс." for sc in SCEN])
    rows.append(["Доход и экономия за 3 года"] + [mln(S[sc]["totals_3y_mln_rub"]["revenue"]) for sc in SCEN])
    rows.append(["Затраты за 3 года"] + [mln(S[sc]["totals_3y_mln_rub"]["costs"]) for sc in SCEN])
    rows.append(["**ROI за 3 года**"] + ["**" + pct(S[sc]["roi_3y"], 1) + "**" for sc in SCEN])
    rows.append(["**NPV за 3 года**"] + ["**" + mln(S[sc]["npv_3y_mln_rub"]) + "**" for sc in SCEN])
    rows.append(["**Срок окупаемости, месяц**"] + ["**" + payback_short(S[sc]["payback_month"]) + "**" for sc in SCEN])
    rows.append(["NPV за 5 лет (справочно)"] + [mln(S[sc]["npv_5y_mln_rub"]) for sc in SCEN])
    rows.append(["Максимальная потребность в финансировании"] + [mln(S[sc]["peak_funding_mln_rub"]) for sc in SCEN])
    rows.append(["Потери, если остановиться на гейте пилота"] + [
        mln(S[sc]["pilot"]["loss_if_stopped_at_gate_mln_rub"]) for sc in SCEN])
    w(table(["Показатель"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    w("Оценка масштаба: те же базовые допущения у банка-лидера (84,4" + NB + "млн MAU, оценка рынка, сценарий 1) "
      "дают ROI за 3 года " + pct(L["roi_3y"], 1) + ", NPV за 3 года " + mln(L["npv_3y_mln_rub"], plus=True)
      + " и окупаемость — " + payback(L["payback_month"]) + ". Постоянные затраты почти не растут с базой, "
      "поэтому крупному банку календарь окупается быстрее.")
    w("")

    # 3. P&L
    w("## 3. P&L базового сценария, млн" + NB + "₽")
    w("")
    rows = []
    for key, code, name in REV:
        arr = b["revenue_by_year_mln_rub"][key]
        rows.append([code, name] + [num(x, 1) for x in arr] + [num(sum(arr), 1)])
    arr = b["revenue_total_by_year_mln_rub"]
    rows.append(["", "**Доход и экономия, всего**"] + ["**" + num(x, 1) + "**" for x in arr]
                + ["**" + num(sum(arr), 1) + "**"])
    for key, code, name in COST:
        arr = b["costs_by_year_mln_rub"][key]
        rows.append([code, name] + [num(x, 1) for x in arr] + [num(sum(arr), 1)])
    arr = b["costs_total_by_year_mln_rub"]
    rows.append(["", "**Затраты, всего**"] + ["**" + num(x, 1) + "**" for x in arr] + ["**" + num(sum(arr), 1) + "**"])
    arr = b["profit_by_year_mln_rub"]
    rows.append(["", "**Прибыль до налога**"] + ["**" + num(x, 1) + "**" for x in arr] + ["**" + num(sum(arr), 1) + "**"])
    rows.append(["", "Накопленный поток на конец года"] + [num(x, 1) for x in b["cumulative_cash_flow_end_of_year_mln_rub"]] + [""])
    w(table(["Код", "Статья", "2027", "2028", "2029", "Итого 3 года"], rows))
    w("")
    ext = b["extension_2030_2031"]
    w("Справочно, продление тех же допущений: прибыль " + mln(ext["profit_mln_rub"][0], plus=True) + " в 2030 году и "
      + mln(ext["profit_mln_rub"][1], plus=True) + " в 2031 году; накопленный поток выходит в плюс — "
      + payback(b["payback_month"]) + ".")
    w("")
    if sum(b["revenue_by_year_mln_rub"]["savings_goals"]) < 0:
        w("Накопительные цели (R3) в минусе: при ставке цели " + pct(A["dep_rate"]["values"]["base"], 1)
          + " и ключевой ставке " + pct(A["key_rate"]["values"]["base"], 0) + " банк почти ничего не зарабатывает на новых "
          "деньгах и платит проценты на переложенные. Это ценность для клиента (раздел 5); успех целей пилот "
          "считает по инкрементальным остаткам (B9), а не по числу целей.")
        w("")

    # 4. Юнит-экономика
    w("## 4. Юнит-экономика: на активного пользователя в год, 2029, ₽")
    w("")
    rows = []
    U = {sc: S[sc]["unit_economics_2029_rub_per_active_user"] for sc in SCEN}
    rows.append(["Активные пользователи, в среднем"] + [num(U[sc]["active_users_avg"], 0) for sc in SCEN])
    for key, code, name in REV:
        rows.append([code + ". " + name] + [num(U[sc]["revenue_by_driver"][key], 1) for sc in SCEN])
    rows.append(["**Доход и экономия**"] + ["**" + num(U[sc]["revenue_total"], 1) + "**" for sc in SCEN])
    rows.append(["Переменные затраты"] + [num(U[sc]["variable_costs"], 1) for sc in SCEN])
    rows.append(["**Маржинальный доход**"] + ["**" + num(U[sc]["contribution"], 1) + "**" for sc in SCEN])
    rows.append(["Постоянные затраты"] + [num(U[sc]["fixed_costs"], 1) for sc in SCEN])
    rows.append(["**Прибыль на активного**"] + ["**" + num(U[sc]["profit"], 1) + "**" for sc in SCEN])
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
          "переменных затрат на поддержку и инфраструктуру, и масштаб не помогает. Это и есть случай, когда пилот "
          "должен остановить проект.")
        w("")

    # 5. Клиент
    w("## 5. Ценность для клиента, ₽ на активного пользователя в год")
    w("")
    C = {sc: S[sc]["client_value_rub_per_active_user_year"] for sc in SCEN}
    rows = [
        ["Не взял заём МФО: нехватку видно заранее"] + [num(C[sc]["avoided_mfo_loans"], 0) for sc in SCEN],
        ["Проценты на накопительной цели под крупный платёж"] + [num(C[sc]["interest_on_savings_goals"], 0) for sc in SCEN],
        ["Отменил ненужную подписку"] + [num(C[sc]["cancelled_subscriptions"], 0) for sc in SCEN],
        ["Заплатил проценты по «мостику» и рассрочке"] + [num(C[sc]["interest_paid_on_bridge_and_installment"], 0) for sc in SCEN],
        ["**Чистая выгода клиента**"] + ["**" + num(C[sc]["net"], 0) + "**" for sc in SCEN],
        ["Всего для активных пользователей в 2029 году"] + [mln(C[sc]["total_2029_mln_rub"]) for sc in SCEN],
    ]
    w(table(["Составляющая"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    w("Заём МФО на сумму и срок «мостика» (" + rub(A["bridge_amt"]["values"]["base"]) + " на "
      + num(A["bridge_days"]["values"]["base"], 0) + NB + "дней) по среднерыночной ПСК " + pct(A["mfo_psk"]["values"]["base"], 1)
      + " обошёлся бы клиенту в " + rub(A["mfo_cost"]["values"]["base"]) + ". Проценты клиента по кредиту банка "
      "показаны со знаком минус: календарь не прячет цену кредита и всегда показывает её в рублях. Кроме денег "
      "клиент получает предсказуемость — это проверяет метрика пилота V6.")
    w("")

    # 6. Чувствительность
    w("## 6. Чувствительность и точка безубыточности")
    w("")
    w("Торнадо: одна величина — пессимистичное или оптимистичное значение, остальные — базовые. NPV за 3 года, "
      "базовый — " + mln(sn["base_npv_3y_mln_rub"]) + ".")
    w("")
    rows = []
    for row in sn["tornado"]:
        a = A.get(row["parameter"])
        if row["parameter"] == "card_uplift":
            f = lambda x: pct(x, 1)  # noqa: E731
        elif row["parameter"] == "dchurn":
            f = lambda x: pp(x, 1)  # noqa: E731
        elif row["parameter"] in ("salary", "client_margin"):
            f = rub
        else:
            f = lambda x, fm=a["excel_format"]: fmt_value(x, fm)  # noqa: E731
        v = row["values"]
        rows.append([row["name"], f(v["pess"]) + " / " + f(v["base"]) + " / " + f(v["opt"]),
                     mln(row["npv_3y_mln_rub"]["pess"]), mln(row["npv_3y_mln_rub"]["opt"]), mln(row["swing_mln_rub"])])
    w(table(["Величина", "Значения: пессим. / база / оптим.", "NPV при пессим.", "NPV при оптим.", "Размах"], rows))
    w("")
    w("При каких значениях проект перестаёт окупаться (остальные величины — базовые):")
    w("")
    w("- NPV за 3 года = 0 при подключении **" + pct(be["connection_share_npv3_zero"], 1) + "** зарплатных MAU (база — "
      + pct(conn0, 0) + "), за 5 лет — при " + pct(be["connection_share_npv5_zero"], 1) + ".")
    w("- Или при эффектах в **" + num(be["effect_multiplier_npv3_zero"], 2) + " раза** выше базовых — "
      + rub(be["effect_per_active_user_2029_rub_npv3_zero"]) + " дохода и экономии на активного пользователя в "
      "2029 году вместо " + rub(U["base"]["revenue_total"]) + "; для NPV за 5 лет хватает множителя "
      + num(be["effect_multiplier_npv5_zero"], 2) + ".")
    alone = (be["active_share_npv3_zero"] > A["active_share"]["values"]["opt"]
             and be["churn_reduction_pp_npv3_zero"] > A["dchurn"]["values"]["opt"])
    w("- Доля активных для NPV за 3 года = 0 — " + pct(be["active_share_npv3_zero"], 1)
      + ", снижение оттока — " + pp(be["churn_reduction_pp_npv3_zero"], 1) + " в год"
      + (": оба значения выше оптимистичных, поодиночке эти рычаги за 3 года проект не вытягивают — нужны "
         "подключение и эффекты вместе." if alone else "."))
    w("- Годовая безубыточность 2029 года — уже при подключении " + pct(be["connection_share_annual_break_even_2029"], 1)
      + ": в установившемся режиме проект прибыльный, за 3 года ему не хватает времени.")
    w("")
    st = sn["stress_npv_3y_mln_rub"]
    w("Стресс базового сценария, NPV за 3 года: без удержания зарплатных клиентов — " + mln(st["without_retention"])
      + "; без интерчейнджа — " + mln(st["without_interchange"]) + "; без экономии на потерях по кредитным картам — "
      + mln(st["without_credit_card_loss_savings"]) + "; только прямые драйверы — " + mln(st["direct_drivers_only"]) + ".")
    w("")
    for key, label in (("grid_npv_3y_mln_rub", "NPV за 3 года"), ("grid_npv_5y_mln_rub", "NPV за 5 лет (справочно)")):
        g = sn[key]
        w("Сетка: " + label + ", млн" + NB + "₽ — доля подключивших × множитель всех эффектов.")
        w("")
        rows = []
        for i, c in enumerate(g["connection_share"]):
            rows.append(["**" + pct(c, 0) + "**"] + [num(x, 1) for x in g["values"][i]])
        w(table(["Подключение \\ эффекты"] + ["×" + num(m, 2) for m in g["effect_multiplier"]], rows))
        w("")

    # 7. Пилот
    w("## 7. Пилот: сколько стоит и что проверит")
    w("")
    Pl = {sc: S[sc]["pilot"] for sc in SCEN}
    rows = [
        ["Клиентов в пилоте (тест + контроль)"] + [num(Pl[sc]["clients"], 0) for sc in SCEN],
        ["Подключат календарь в тестовой группе"] + [num(Pl[sc]["test_connected"], 0) for sc in SCEN],
        ["Активные пользователи в тестовой группе"] + [num(Pl[sc]["test_active"], 0) for sc in SCEN],
        ["Начало пилота / гейт / начало раскатки, месяц"] + [
            "%d / %d / %d" % (Pl[sc]["start_month"], Pl[sc]["gate_month"], Pl[sc]["scale_start_month"]) for sc in SCEN],
        ["Затраты до начала раскатки"] + [mln(Pl[sc]["costs_before_scale_mln_rub"]) for sc in SCEN],
        ["из них с начала пилота до раскатки"] + [mln(Pl[sc]["costs_pilot_to_scale_mln_rub"]) for sc in SCEN],
        ["Доход и экономия с начала пилота до раскатки"] + [mln(Pl[sc]["revenue_pilot_to_scale_mln_rub"], 2) for sc in SCEN],
        ["**Потери, если остановиться на гейте пилота**"] + [
            "**" + mln(Pl[sc]["loss_if_stopped_at_gate_mln_rub"]) + "**" for sc in SCEN],
        ["Потери, если отказаться от раскатки после наблюдения когорты"] + [
            mln(Pl[sc]["loss_if_not_scaled_after_cohort_mln_rub"]) for sc in SCEN],
    ]
    w(table(["Показатель"] + [SCEN_RU[s] for s in SCEN], rows))
    w("")
    w("Пилот сам не окупается и не должен: его задача — за " + mln(b["pilot"]["loss_if_stopped_at_gate_mln_rub"])
      + " (MVP и пилот до гейта) проверить величины, от которых зависит решение. Безубыточность по конверсии: "
      "гипотеза подключения A1 — " + pct(conn0, 0) + " за первый месяц; NPV за 3 года выходит в ноль при "
      + pct(be["connection_share_npv3_zero"], 1) + ", за 5 лет — при " + pct(be["connection_share_npv5_zero"], 1)
      + ", годовая безубыточность — при " + pct(be["connection_share_annual_break_even_2029"], 1) + ".")
    w("")
    w(table(["Драйвер модели", "Величины", "Метрики пилота"],
            [[c["driver"], c["codes"], typo(c["metrics"])] for c in data["pilot_checks"]]))
    w("")
    w("Решение о раскатке банк принимает по гейтам пилота, решение о монетизации — после 6 месяцев наблюдения "
      "кредитной когорты: просрочка 90+ не хуже когорты «из рассылки», каннибализация не выше 0,5, вклад "
      "портфеля больше нуля. После пилота каждый драйвер берётся по измеренной разнице «тест − контроль».")
    w("")

    # 8. Допущения
    w("## 8. Допущения")
    w("")
    w("Входные величины по сценариям: пессимистичный / базовый / оптимистичный. Расчётные величины — формулы "
      "листа «Допущения» книги. Внешние данные проверены " + data["meta"]["checked"] + ".")
    w("")
    groups = []
    for a in data["assumptions"]:
        if a["group"] not in groups:
            groups.append(a["group"])
    for g in groups:
        rows = []
        for a in data["assumptions"]:
            if a["group"] != g or a["status"] == "расчёт":
                continue
            v = a["values"]
            if v["pess"] == v["base"] == v["opt"]:
                vals = fmt_value(v["base"], a["excel_format"])
            else:
                vals = " / ".join(fmt_value(v[s], a["excel_format"]) for s in SCEN)
            src = typo(a["source"])
            if a["url"]:
                title = [s["title"] for s in data["sources"] if s["url"] == a["url"]][0]
                src += " — [" + typo(title) + "](" + a["url"] + ")"
            rows.append([a["code"], typo(a["name"]) + ", " + typo(a["unit"]), vals, a["status"], src])
        if not rows:
            continue
        w("**" + g + "**")
        w("")
        w(table(["Код", "Величина", "Значение", "Статус", "Источник или обоснование"], rows))
        w("")

    # 9. Не включено
    w("## 9. Что не включено в модель")
    w("")
    for item in data["not_included"]:
        w("- " + typo(item))
    w("")

    # 10. Источники
    w("## 10. Источники")
    w("")
    w("Все ссылки открыты и проверены " + data["meta"]["checked"] + ".")
    w("")
    for i, s in enumerate(data["sources"], 1):
        w("%d. [%s](%s) — %s." % (i, typo(s["title"]), s["url"], ", ".join(s["used_in"])))
    w("")
    return "\n".join(out)
