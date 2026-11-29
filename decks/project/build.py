"""Сборка презентации проекта: числа из финмодели и документов → decks/project/index.html.

  python -X utf8 decks/project/build.py            # собрать index.html из src.html
  python -X utf8 decks/project/build.py --check    # только проверить, что index.html совпадает со сборкой

Шаблон src.html содержит метки {{ключ}}. Каждый ключ описан в NUMS:
  * ("json", "файл#путь", знаков, множитель, со_знаком) — число из JSON, путь через точку,
    индексы [0] и отбор [поле=значение];
  * ("md", "файл", "фрагмент источника", "текст на слайде", значение) — число из документа:
    сборка проверяет, что фрагмент по-прежнему есть в источнике;
  * ("raw", "файл#путь", множитель) — число без форматирования (для ширины полос в CSS);
  * ("month", "файл#путь") — номер месяца модели → «август 2027» (старт — meta.start_month);
    month_prep / month_gen — то же в предложном и родительном падеже, span — пара месяцев → «январь–март 2027».
После сборки пишется реестр чисел dist/numbers-deck.json.
"""
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
FM = "docs/analytics/finmodel-data.json"
MD_MARKET = "docs/analytics/market.md"
MD_SOURCES = "research/sources.md"
MD_ARCH = "docs/analytics/architecture.md"
MD_APP = "docs/tech/app.md"
MD_PARSER = "docs/tech/statement-parser.md"
MD_ANDROID = "docs/tech/android.md"
MD_METRICS = "docs/analytics/metrics.md"
MD_EVID = "research/problem-evidence.md"

MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь",
          "октябрь", "ноябрь", "декабрь"]
MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября",
              "октября", "ноября", "декабря"]
MONTHS_PREP = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре",
               "октябре", "ноябре", "декабре"]

S = "slide.scenarios[scenario={}]."
TL = "metrics_handoff.timeline_base."
NUMS = {
    # слайд 9 — юнит-экономика 2029
    "ue_client": ("json", FM + "#slide.unit_economics_2029.client_net_benefit_rub", 0, 1, False),
    "ue_rev": ("json", FM + "#slide.unit_economics_2029.revenue_rub", 1, 1, False),
    "ue_contr": ("json", FM + "#slide.unit_economics_2029.contribution_rub", 1, 1, False),
    "ue_profit": ("json", FM + "#slide.unit_economics_2029.profit_rub", 1, 1, False),
    "ue_profit0": ("json", FM + "#slide.unit_economics_2029.profit_rub", 0, 1, False),
    "ue_be": ("json", FM + "#slide.unit_economics_2029.break_even_connection_share", 1, 100, False),
    "ue_rev_raw": ("raw", FM + "#slide.unit_economics_2029.revenue_rub", 1),
    "ue_contr_raw": ("raw", FM + "#slide.unit_economics_2029.contribution_rub", 1),
    "ue_profit_raw": ("raw", FM + "#slide.unit_economics_2029.profit_rub", 1),
    # сценарии
    "pess_npv3": ("json", FM + "#" + S.format("pess") + "npv_3y_mln_rub", 1, 1, True),
    "pess_npv5": ("json", FM + "#" + S.format("pess") + "npv_5y_mln_rub", 1, 1, True),
    "pess_roi": ("json", FM + "#scenarios.pess.roi_3y", 1, 100, True),
    "base_npv3": ("json", FM + "#" + S.format("base") + "npv_3y_mln_rub", 1, 1, True),
    "base_npv5": ("json", FM + "#" + S.format("base") + "npv_5y_mln_rub", 1, 1, True),
    "base_roi": ("json", FM + "#summary.roi_3y", 1, 100, True),
    "base_pb": ("json", FM + "#" + S.format("base") + "payback_month", 0, 1, False),
    "base_pb_date": ("month", FM + "#" + S.format("base") + "payback_month"),
    "base_pb_prep": ("month_prep", FM + "#" + S.format("base") + "payback_month"),
    "opt_npv3": ("json", FM + "#" + S.format("opt") + "npv_3y_mln_rub", 1, 1, True),
    "opt_npv5": ("json", FM + "#" + S.format("opt") + "npv_5y_mln_rub", 1, 1, True),
    "opt_roi": ("json", FM + "#scenarios.opt.roi_3y", 1, 100, True),
    "opt_pb": ("json", FM + "#" + S.format("opt") + "payback_month", 0, 1, False),
    "opt_pb_date": ("month", FM + "#" + S.format("opt") + "payback_month"),
    "lead_npv3": ("json", FM + "#slide.leader.npv_3y_mln_rub", 1, 1, True),
    "lead_npv5": ("json", FM + "#slide.leader.npv_5y_mln_rub", 1, 1, True),
    "lead_roi": ("json", FM + "#leader_scale.roi_3y", 1, 100, True),
    "lead_pb": ("json", FM + "#slide.leader.payback_month", 0, 1, False),
    "lead_margin": ("json", FM + "#slide.leader.cost_margin_3y", 0, 100, False),
    # структура дохода за 3 года
    "rev_ret": ("json", FM + "#slide.pilot_vs_rollout[driver=Удержание зарплатных клиентов].revenue_share_3y", 1, 100, False),
    "rev_loss": ("json", FM + "#slide.pilot_vs_rollout[7].revenue_share_3y", 1, 100, False),
    "rev_spend": ("json", FM + "#slide.pilot_vs_rollout[driver=Траты по карте банка].revenue_share_3y", 1, 100, False),
    "rev_credit": ("json", FM + "#slide.credit.share_of_revenue_npv_3y", 1, 100, False),
    "rev_ret_raw": ("raw", FM + "#slide.pilot_vs_rollout[driver=Удержание зарплатных клиентов].revenue_share_3y", 100),
    "rev_loss_raw": ("raw", FM + "#slide.pilot_vs_rollout[7].revenue_share_3y", 100),
    "rev_spend_raw": ("raw", FM + "#slide.pilot_vs_rollout[driver=Траты по карте банка].revenue_share_3y", 100),
    "rev_credit_raw": ("raw", FM + "#slide.credit.share_of_revenue_npv_3y", 100),
    # слайд 10 — гейт
    "gate_price": ("json", FM + "#slide.gate.pilot_price_mln_rub", 1, 1, False),
    "gate_price_pess": ("json", FM + "#slide.gate.pilot_price_pess_opt_mln_rub[0]", 1, 1, False),
    "gate_price_opt": ("json", FM + "#slide.gate.pilot_price_pess_opt_mln_rub[1]", 1, 1, False),
    "gate_thr": ("json", FM + "#slide.gate.threshold_active_users_share_of_test_group", 2, 100, False),
    "gate_base": ("json", FM + "#slide.gate.base_active_users_share_of_test_group", 2, 100, False),
    "gate_fwd": ("json", FM + "#slide.gate.forward_npv_decision_mln_rub.base", 1, 1, True),
    "weak_max": ("json", FM + "#slide.gate.outcomes[1].loss_pre_tax_mln_rub", 1, 1, False),
    "weak_month": ("json", FM + "#slide.gate.outcomes[1].month", 0, 1, False),
    "weak_r1": ("json", FM + "#slide.gate.outcomes[1].loss_to_review1_mln_rub", 1, 1, False),
    # слайд 7 — сценарный канал
    "sc_npv3": ("json", FM + "#summary.scenario_channel_npv_3y_mln_rub", 1, 1, True),
    "payday_be": ("json", FM + "#summary.payday_break_even_new_money_share", 1, 100, False),
    # слайд 11 — что измерит раскатка
    "drivers": ("json", FM + "#slide.rollout_proof.drivers_share", 1, 100, False),
    "pow10": ("json", FM + "#slide.rollout_proof.power_retention", 0, 100, False),
    "pow20": ("json", FM + "#slide.rollout_proof.power_retention_holdout20", 0, 100, False),
    # дорожная карта (месяцы модели)
    "m_pilot": ("json", FM + "#" + TL + "start_month", 0, 1, False),
    "m_gate": ("json", FM + "#" + TL + "gate_month", 0, 1, False),
    "m_gate_date": ("month", FM + "#" + TL + "gate_month"),
    "m_gate_prep": ("month_prep", FM + "#" + TL + "gate_month"),
    "m_scale": ("json", FM + "#" + TL + "scale_start_month", 0, 1, False),
    "m_partner": ("json", FM + "#" + TL + "partner_offers_month", 0, 1, False),
    "m_rev1": ("json", FM + "#" + TL + "review1_month", 0, 1, False),
    "m_rev2": ("json", FM + "#" + TL + "review2_month", 0, 1, False),
    "m_bridge": ("json", FM + "#" + TL + "bridge_for_all_month", 0, 1, False),
    "m_inst": ("json", FM + "#" + TL + "installment_for_all_month", 0, 1, False),
    "m_pilot_end": ("json", FM + "#" + TL + "pilot_months[1]", 0, 1, False),
    "m_mvp_end": ("json", FM + "#" + TL + "mvp_phase_months[1]", 0, 1, False),
    "m_mvp_span": ("span", FM + "#" + TL + "mvp_phase_months"),
    "m_prep_date": ("month", FM + "#" + TL + "mvp_phase_months[1]"),
    "m_pilot_span": ("span", FM + "#" + TL + "pilot_months"),
    "m_scale_gen": ("month_gen", FM + "#" + TL + "scale_start_month"),
    "m_rev1_date": ("month", FM + "#" + TL + "review1_month"),
    "m_rev2_date": ("month", FM + "#" + TL + "review2_month"),
    "m_bridge_gen": ("month_gen", FM + "#" + TL + "bridge_for_all_month"),
    "m_inst_gen": ("month_gen", FM + "#" + TL + "installment_for_all_month"),
    "m_gate_scratch_date": ("month", FM + "#" + TL + "from_scratch.gate_month"),
    # ценность сделанной работы: старт с MVP v3 против «С нуля»
    "wv_price_scratch": ("json", FM + "#work_value.base.from_scratch.pilot_price_mln_rub", 1, 1, False),
    "wv_price_notshort": ("json", FM + "#work_value.if_phase_not_shortened.mvp_v3.pilot_price_mln_rub", 1, 1, False),
    "wv_npv3_scratch": ("json", FM + "#work_value.base.from_scratch.npv_3y_mln_rub", 1, 1, True),
    "wv_pb_scratch": ("json", FM + "#work_value.base.from_scratch.payback_month", 0, 1, False),
    "wv_lo": ("json", FM + "#work_value.value_range_base.pilot_price_lower_mln_rub[0]", 1, 1, False),
    "wv_hi": ("json", FM + "#work_value.value_range_base.pilot_price_lower_mln_rub[1]", 1, 1, False),
    "wv_npv_lo": ("json", FM + "#work_value.value_range_base.npv_3y_higher_mln_rub[0]", 1, 1, False),
    "wv_npv_hi": ("json", FM + "#work_value.value_range_base.npv_3y_higher_mln_rub[1]", 1, 1, False),
    "wv_team_v3": ("json", FM + "#work_value.packages_total.team_fte_months_mvp_v3", 1, 1, False),
    "wv_team_scratch": ("json", FM + "#work_value.packages_total.team_fte_months_from_scratch", 0, 1, False),
    "wv_team_saved": ("json", FM + "#work_value.base.delta.team_fte_months_mvp", 1, -1, False),
    "wv_npv3_notshort": ("json", FM + "#work_value.if_phase_not_shortened.mvp_v3.npv_3y_mln_rub", 1, 1, True),
    # гейт 2: объём когорты продукта
    "cohort_n": ("json", FM + "#metrics_handoff.gate2.cohort_needed", 0, 1, False),
    # запас по подключению: NPV за 5 лет = 0 и годовая безубыточность
    "be_5y": ("json", FM + "#summary.break_even_connection_share_5y", 1, 100, False),
    "be_3y": ("json", FM + "#summary.break_even_connection_share_3y", 1, 100, False),
    # рычаги банка
    "lev_rate": ("json", FM + "#slide.levers[0].delta_npv_3y_mln_rub", 1, 1, True),
    "lev_fast": ("json", FM + "#slide.levers[3].delta_npv_3y_mln_rub", 1, 1, True),
    "lev_wait": ("json", FM + "#slide.levers[2].delta_npv_3y_mln_rub", 1, 1, True),
    "lev_hold": ("json", FM + "#slide.levers[4].delta_npv_3y_mln_rub", 1, 1, True),
    # рынок (docs/analytics/market.md)
    "mk_tam": ("md", MD_MARKET, "56,2&nbsp;млн", "56,2", 56.2),
    "mk_sam": ("md", MD_MARKET, "**17,9&nbsp;млн**", "17,9", 17.9),
    "mk_range": ("md", MD_MARKET, "14,0–18,5&nbsp;млн", "14,0–18,5", 14.0),
    "mk_mob": ("md", MD_MARKET, "56,2&nbsp;млн × 74&nbsp;%", "74", 74),
    "mk_bank": ("md", MD_MARKET, "9,72&nbsp;млн", "9,72", 9.72),
    "mk_som": ("md", MD_MARKET, "× 0,15 = 1,458&nbsp;млн", "1,5", 1.5),
    "mk_lead": ("md", MD_MARKET, "30,4&nbsp;млн", "30,4", 30.4),
    "mk_lead_som": ("md", MD_MARKET, "**4,6&nbsp;млн", "4,6", 4.6),
    "mk_import": ("md", MD_MARKET, "**+0,7&nbsp;млн / +0,2", "+0,2", 0.2),
    "mk_import_lead": ("md", MD_MARKET, "**+0,7&nbsp;млн / +0,2", "+0,7", 0.7),
    "mk_pilot_share": ("md", MD_MARKET, "320&nbsp;000 клиентов — 3,3&nbsp;%", "3,3", 3.3),
    # проблема (research/sources.md, docs/analytics/market.md)
    "pr_hard": ("md", MD_SOURCES, "28&nbsp;% — «хватало, но с", "28", 28),
    "pr_lack": ("md", MD_SOURCES, "15&nbsp;% — «не хватало»", "15", 15),
    "pr_young": ("md", MD_EVID, "таких 47–56&nbsp;%", "47–56", 47),
    "pr_unst": ("md", MD_SOURCES, "выросла с 56,4 до 65,0&nbsp;%", "65", 65),
    "pr_unst0": ("md", MD_SOURCES, "выросла с 56,4 до 65,0&nbsp;%", "56,4", 56.4),
    "pr_late": ("md", MD_SOURCES, "задержка зарплаты — 34&nbsp;%", "34", 34),
    "pr_forgot": ("md", MD_SOURCES, "«забыл оплатить» — 11&nbsp;%", "11", 11),
    "pr_one": ("md", MD_SOURCES, "нком пользуются 14&nbsp;% клиентов", "14", 14),
    "pr_cash": ("md", MD_SOURCES, "Наличными в повседневных расчётах пользуются 27&nbsp;%", "27", 27),
    # техника
    "t_ops": ("md", MD_ARCH, "26 операций OpenAPI 3.0", "26", 26),
    "t_cpu": ("md", MD_ARCH, "7,8&nbsp;ч (365 дней)", "7,8", 7.8),
    "t_rps": ("md", MD_ARCH, "3,0 в секунду", "3", 3),
    "t_disk": ("md", MD_ARCH, "≈&nbsp;66&nbsp;ГБ (365 дней)", "66", 66),
    "t_scale": ("md", MD_ARCH, "40 потоков на ночь", "40", 40),
    "t_tests": ("md", "README.md", "249&nbsp;автотестов в 15&nbsp;файлах", "249", 249),
    "t_ui": ("md", "README.md", "854 проверки интерфейса в Chrome (прогон 29.11.2026)", "854", 854),
    "t_apk": ("md", MD_ANDROID, "байт (0,94&nbsp;МБ); веб-часть", "0,94", 0.94),
    "p_checks": ("md", MD_PARSER, "всего 569 проверок и 41&nbsp;355 операций без расхожд", "569", 569),
    "p_ops": ("md", MD_PARSER, "всего 569 проверок и 41&nbsp;355 операций без расхожд", "41&nbsp;355", 41355),
    "pilot_n": ("md", MD_METRICS, "320&nbsp;000 зарплатных клиентов", "320&nbsp;000", 320000),
}

# торнадо: 7 строк — подписи короче названий из модели
TORNADO = ["Доля подключивших", "Снижение оттока", "Потери по кредитным картам", "Доля активных",
           "Ставка накопительного счёта", "Траты по карте", "Зарплата команды"]
TORNADO_WHO = ["гейт 1", "раскатка", "модель риска", "гейт 1", "казначейство", "раскатка", "бюджет"]
TORNADO_LO, TORNADO_HI = -90.0, -4.0


def load(rel, cache={}):
    if rel not in cache:
        p = ROOT / rel
        cache[rel] = json.loads(p.read_text(encoding="utf-8")) if rel.endswith(".json") else p.read_text(encoding="utf-8")
    return cache[rel]


def resolve(ref):
    rel, loc = ref.split("#", 1)
    obj = load(rel)
    for part in re.findall(r"[^.\[\]]+|\[[^\]]+\]", loc):
        if part.startswith("["):
            inner = part[1:-1]
            if "=" in inner:
                k, v = inner.split("=", 1)
                obj = next(x for x in obj if str(x.get(k)) == v)
            else:
                obj = obj[int(inner)]
        else:
            obj = obj[part]
    return obj


def fmt(v, digits, sign=False):
    r = round(v, digits)
    s = f"{abs(r):,.{digits}f}".replace(",", " ").replace(".", ",")
    if abs(r) >= 1000:
        s = s.replace(" ", "&nbsp;")
    else:
        s = s.replace(" ", "")
    if r < 0:
        s = "−" + s
    elif sign and r > 0:
        s = "+" + s
    return s


def month_of(m, forms=MONTHS):
    y0, m0 = map(int, str(load(FM)["meta"]["start_month"]).split("-"))
    k = (m0 - 1) + int(m) - 1
    return f"{forms[k % 12]} {y0 + k // 12}"


def build_values():
    vals, registry, problems = {}, [], []
    for key, spec in NUMS.items():
        kind = spec[0]
        if kind == "json":
            _, ref, digits, scale, sign = spec
            v = resolve(ref) * scale
            text = fmt(v, digits, sign)
            vals[key] = text
            item = {"text": text, "value": round(v, digits), "source": ref, "round": digits}
            if scale != 1:
                item["scale"] = scale
            registry.append(item)
        elif kind == "raw":
            _, ref, scale = spec
            vals[key] = f"{resolve(ref) * scale:.3f}"
        elif kind in ("month", "month_prep", "month_gen"):
            _, ref = spec
            forms = {"month": MONTHS, "month_prep": MONTHS_PREP, "month_gen": MONTHS_GEN}[kind]
            vals[key] = month_of(resolve(ref), forms)
        elif kind == "span":
            _, ref = spec
            a, b = resolve(ref)
            ya, yb = month_of(a).split()[1], month_of(b).split()[1]
            vals[key] = (f"{month_of(a).split()[0]}–{month_of(b)}" if ya == yb
                         else f"{month_of(a)} – {month_of(b)}")
        elif kind == "md":
            _, rel, frag, text, value = spec
            if frag not in load(rel):
                problems.append(f"{key}: фрагмент «{frag}» не найден в {rel}")
            vals[key] = text
            registry.append({"text": text, "value": value, "source": f"{rel}#{frag}"})
    # торнадо — подписи и геометрия полос
    rows = load(FM)["slide"]["tornado_top7"]
    base = resolve(FM + "#" + S.format("base") + "npv_3y_mln_rub")
    span = TORNADO_HI - TORNADO_LO
    vals["tor_base"] = fmt(base, 1, True)
    vals["tor_base_x"] = f"{(base - TORNADO_LO) / span * 100:.2f}"
    html_rows = []
    for i, (row, label, who) in enumerate(zip(rows, TORNADO, TORNADO_WHO)):
        lo, hi = sorted((row["npv_pess"], row["npv_opt"]))
        left = (lo - TORNADO_LO) / span * 100
        width = max((hi - lo) / span * 100, 0.6)
        p, o = fmt(row["npv_pess"], 1, True), fmt(row["npv_opt"], 1, True)
        note = ' <span class="tor-note">оптимистично = база</span>' if abs(row["npv_opt"] - base) < 0.05 else ""
        html_rows.append(
            f'<div class="tor-row"><span class="tor-name">{label}<small>{who}</small></span>'
            f'<span class="tor-track"><i class="tor-bar" style="left:{left:.2f}%;width:{width:.2f}%"></i>'
            f'<b class="tor-v l" style="left:{left:.2f}%">{p}</b>'
            f'<b class="tor-v r" style="left:{left + width:.2f}%">{o}{note}</b></span></div>')
        for j, (fld, txt) in enumerate((("npv_pess", p), ("npv_opt", o))):
            registry.append({"text": txt, "value": round(row[fld], 1),
                             "source": f"{FM}#slide.tornado_top7[{i}].{fld}", "round": 1})
    vals["tornado_rows"] = "\n          ".join(html_rows)
    registry.append({"text": vals["tor_base"], "value": round(base, 1),
                     "source": FM + "#" + S.format("base") + "npv_3y_mln_rub", "round": 1})
    return vals, registry, problems


def context_fragment(out, text):
    """Фрагмент видимого текста слайда вокруг числа: от ближайшего «>» до «<», не длиннее ±48 знаков.
    Число не должно быть частью другого числа; фрагмент должен встречаться в index.html один раз."""
    body = out[out.find("<body"):] if "<body" in out else out
    base = len(out) - len(body)
    start = 0
    while True:
        i = body.find(text, start)
        if i < 0:
            return text if text in out and len(text) > 12 else None
        start = i + 1
        before = body[i - 1] if i else " "
        after = body[i + len(text):i + len(text) + 2]
        if before.isdigit() or before in ",." or (after[:1].isdigit()) or (after[:1] in ",." and after[1:2].isdigit()):
            continue
        lt, gt = body.rfind("<", 0, i), body.rfind(">", 0, i)
        if lt > gt:          # внутри тега или атрибута
            continue
        a = max(gt + 1, i - 48)
        nxt = body.find("<", i + len(text))
        b = min(nxt if nxt >= 0 else len(body), i + len(text) + 48)
        frag = body[a:b]
        # не резать сущность &nbsp; и слова пополам
        while frag and frag[0] not in " >" and a > gt + 1 and a < i:
            a += 1
            frag = body[a:b]
        frag = frag.strip()
        if text in frag and out.count(frag) == 1:
            return frag
        if text in frag and len(frag) > len(text):
            return frag


def render():
    vals, registry, problems = build_values()
    src = (HERE / "src.html").read_text(encoding="utf-8")
    missing = set()

    def sub(m):
        k = m.group(1)
        if k not in vals:
            missing.add(k)
            return m.group(0)
        return vals[k]

    out = re.sub(r"\{\{\s*([a-z0-9_]+)\s*\}\}", sub, src)
    out = out.replace("<!-- Шаблон: числа подставляет build.py -->\n", "")
    if missing:
        problems.append("нет значений для меток: " + ", ".join(sorted(missing)))
    if "{{" in out or re.search(r"\{\{\s*[a-z0-9_]+\s*\}\}", out):
        problems.append("в index.html остались метки шаблона")
    return out, registry, problems


def main():
    check = "--check" in sys.argv
    out, registry, problems = render()
    idx = HERE / "index.html"
    if check:
        same = idx.exists() and idx.read_text(encoding="utf-8") == out
        print(json.dumps({"index_up_to_date": same, "problems": problems}, ensure_ascii=False, indent=1))
        sys.exit(0 if same and not problems else 1)
    if any(p.startswith("нет значений") or "метки" in p for p in problems):
        print(json.dumps({"problems": problems}, ensure_ascii=False, indent=1))
        sys.exit(1)
    idx.write_text(out, encoding="utf-8", newline="\n")
    reg = ROOT / "dist" / "numbers-deck.json"
    # в реестр — только фрагменты, которые реально есть в index.html; короткое число («81», «7»)
    # записываем вместе с соседним текстом слайда, чтобы сверка нашла именно это место
    seen, items = set(), []
    for it in registry:
        ctx = context_fragment(out, it["text"])
        if ctx is None:
            continue
        it = dict(it, text=ctx)
        key = (it["text"], it["source"])
        if key in seen:
            continue
        seen.add(key)
        items.append(it)
    reg.parent.mkdir(parents=True, exist_ok=True); reg.write_text(json.dumps({"file": "decks/project/index.html", "items": items}, ensure_ascii=False, indent=1),
                   encoding="utf-8")
    print(json.dumps({"written": "decks/project/index.html", "numbers": len(items), "problems": problems},
                     ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
