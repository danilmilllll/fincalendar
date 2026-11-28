# -*- coding: utf-8 -*-
"""Сборка калькулятора юзабилити-теста MVP v3: research/kit/sus-calculator.xlsx.

Книга без макросов, только формулы. Ячейки ввода пустые: данных участников
в книге нет. Спецификация — research/kit/README.md, раздел 9; ключ SUS —
research/kit/sus-form.md; пороги и решение — research/usability-test.md,
разделы 6, 8 и 10.

Запуск: python -X utf8 research/kit/build_sus_calculator.py [путь_к_xlsx]
"""
import os
import sys

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule, FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

NB = " "  # неразрывный пробел

# Палитра docs/03-design-system.md
NAVY = "0B2380"
TEXT = "0B1A4A"
MUTED = "4A5A85"
INPUT = "CDEBFF"      # голубой: ячейки ввода
WHITE = "FFFFFF"
GREEN = "C8F7E1"      # светлый вариант #8EF0C4
PINK = "FFCCD3"
GRAY = "E7EEF9"
AMBER = "FFE3BF"      # светлый вариант #FFC37A
LINE = "C4D0F3"

FONT = "Arial"
F_BASE = Font(name=FONT, size=10, color=TEXT)
F_BOLD = Font(name=FONT, size=10, color=TEXT, bold=True)
F_MUTED = Font(name=FONT, size=9, color=MUTED, italic=True)
F_HEAD = Font(name=FONT, size=10, color=WHITE, bold=True)
F_TITLE = Font(name=FONT, size=14, color=NAVY, bold=True)
F_BLOCK = Font(name=FONT, size=11, color=NAVY, bold=True)

FILL = {k: PatternFill("solid", fgColor=v) for k, v in
        {"navy": NAVY, "input": INPUT, "white": WHITE, "green": GREEN,
         "pink": PINK, "gray": GRAY, "amber": AMBER}.items()}
THIN = Side(style="thin", color=LINE)
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
WRAP = Alignment(wrap_text=True, vertical="top")
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)

CODES = ["У%d" % i for i in range(1, 9)]          # У1–У8
P_FIRST, P_LAST = 5, 12                            # строки участников
TASKS = [
    ("Т1", "Первый запуск"),
    ("Т2", "Когда придут деньги"),
    ("Т3", "Хватит ли до зарплаты"),
    ("Т4", "На что больше всего трачу"),
    ("Т5", "Запросить выписку"),
    ("Т6", "Поправить категорию"),
    ("Т7", "Удалить импортированные данные"),
    ("Т8", "Почему предлагают лимит"),
    ("Т9", "Сколько можно отложить"),
    ("Т10", "Покупка за 50" + NB + "000" + NB + "₽"),
]
ALLOWED_FAILS = {"Т1": 1, "Т2": 1, "Т3": 1, "Т4": 1, "Т5": 1, "Т6": 1,
                 "Т7": 0, "Т8": 0, "Т9": 1, "Т10": 0}
CRIT_CONTROL = {"Т5", "Т7", "Т8", "Т10"}
TCOLS = [get_column_letter(2 + i) for i in range(10)]   # B..K
FLAG = "Участники!$G$%d:$G$%d" % (P_FIRST, P_LAST)      # «сессия завершена»
NO_DATA = "нет данных"


def style(cell, kind="formula", bold=False, fmt=None, align=None):
    cell.border = BOX
    if kind == "input":
        cell.fill = FILL["input"]
        cell.font = F_BASE
    elif kind == "head":
        cell.fill = FILL["navy"]
        cell.font = F_HEAD
        cell.alignment = CENTER
    elif kind == "label":
        cell.font = F_BOLD if bold else F_BASE
        cell.alignment = WRAP
    else:
        cell.fill = FILL["white"]
        cell.font = F_BOLD if bold else F_BASE
    if fmt:
        cell.number_format = fmt
    if align:
        cell.alignment = align
    elif kind in ("input", "formula"):
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)


def put(ws, ref, value, kind="formula", **kw):
    c = ws[ref]
    c.value = value
    style(c, kind, **kw)
    return c


def title(ws, text, note):
    ws["A1"] = text
    ws["A1"].font = F_TITLE
    ws["A2"] = note
    ws["A2"].font = F_MUTED


def status_colors(ws, rng):
    """Цвета итогов: зелёный — пройдено, розовый — ниже порога, серый — нет данных."""
    for words, fill in (
        (["пройден", "выполнено", "совпало", "не ниже порога 68"], "green"),
        (["ниже порога", "нарушено", "не выполнено", "ошибка", "ниже порога 68",
          "не все ответы", "не все отметки"], "pink"),
        (["разобрать первыми"], "amber"),
        ([NO_DATA, "нет ответов"], "gray"),
    ):
        for w in words:
            ws.conditional_formatting.add(
                rng, CellIsRule(operator="equal", formula=['"%s"' % w], fill=FILL[fill]))


def widths(ws, spec):
    for col, w in spec.items():
        ws.column_dimensions[col].width = w


def dv_list(ws, items, rng, prompt):
    dv = DataValidation(type="list", formula1='"%s"' % ",".join(items), allow_blank=True,
                        showErrorMessage=True, errorTitle="Недопустимое значение",
                        error="Выберите значение из списка: " + ", ".join(items),
                        promptTitle="Ввод", prompt=prompt, showInputMessage=True)
    ws.add_data_validation(dv)
    dv.add(rng)


def dv_whole(ws, lo, hi, rng, prompt):
    dv = DataValidation(type="whole", operator="between", formula1=str(lo), formula2=str(hi),
                        allow_blank=True, showErrorMessage=True, errorTitle="Недопустимое значение",
                        error="Нужно целое число от %d до %d" % (lo, hi),
                        promptTitle="Ввод", prompt=prompt, showInputMessage=True)
    ws.add_data_validation(dv)
    dv.add(rng)


def dv_decimal(ws, lo, hi, rng, prompt):
    dv = DataValidation(type="decimal", operator="between", formula1=str(lo), formula2=str(hi),
                        allow_blank=True, showErrorMessage=True, errorTitle="Недопустимое значение",
                        error="Нужно число от %d до %d" % (lo, hi),
                        promptTitle="Ввод", prompt=prompt, showInputMessage=True)
    ws.add_data_validation(dv)
    dv.add(rng)


# ---------------------------------------------------------------- листы

def sheet_howto(wb):
    ws = wb.active
    ws.title = "Как пользоваться"
    title(ws, "Калькулятор юзабилити-теста MVP v3",
          "MVP v3, ноябрь 2026 · команда проекта. Книга без макросов, только формулы. "
          "Данных участников в книге нет.")
    rows = [
        ("Порядок работы", None),
        ("1", "Перед вводом сохраните копию книги вне репозитория: заполненная копия хранится у команды "
              "(README набора, раздел 10). В репозитории книга остаётся пустой."),
        ("2", "Лист «Участники»: для У1–У8 выберите платформу, возрастную группу, отметки «да» или «нет» "
              "и «Сессия завершена». В расчёт задач и SUS попадают только завершённые сессии."),
        ("3", "Лист «Задачи»: перенесите из протоколов сессий пять блоков — итог задачи, время в секундах, "
              "SEQ (1–7), лишние действия, критические ошибки. Коды протокола: У — «успех», "
              "П — «с подсказкой», Н — «неудача», ПР — «пропуск»."),
        ("4", "Лист «Подпункты»: «да» или «нет» по контрольным вопросам Т5, Т8, Т9 и Т10."),
        ("5", "Лист «SUS»: ответы участника на утверждения 1–10, целые от 1 до 5, в том порядке, как на листе "
              "SUS. Балл считается только при всех 10 ответах."),
        ("6", "Итоги по каждой задаче — внизу листа «Задачи» (блок «Итоги по задаче»), итог SUS — внизу листа "
              "«SUS», решение по раунду и сводка для отчёта — лист «Решение»."),
        ("7", "Лист «Пороги» меняют, только если изменился протокол. Лист «Проверка формулы» показывает, "
              "что формула балла SUS считает верно: везде должно стоять «совпало»."),
        ("8", "Ни одна цифра не дописывается и не округляется в пользу порога: пропуски и незаконченные "
              "сессии вносятся как есть (протокол, раздел 11)."),
        ("Что значат цвета", None),
        ("голубой", "ячейка для ввода"),
        ("белый", "формула: не редактировать"),
        ("тёмно-синий", "заголовок"),
        ("зелёный", "порог пройден, квота выполнена, проверка совпала"),
        ("розовый", "ниже порога, нарушено, не все ответы или отметки"),
        ("оранжевый", "задачу разбираем первыми (медиана SEQ ниже 5,5)"),
        ("серый", "«нет данных»: отметки ещё не внесены"),
        ("Как читать итог", None),
        ("SUS", "Средний балл раунда сравнивается с порогом 68 (гипотеза команды). Ниже 50 — неприемлемо, "
                "от 50 до 68 — ниже среднего, 68 и выше — не ниже среднего, выше 70 — «приемлемо» "
                "(протокол, раздел 8). Балл SUS — не процент."),
        ("Задачи", "«x из n» — успехи без подсказки из числа участников, у которых задача не пропущена. "
                   "Неудачи для порога = n − успехов без подсказки: успех с подсказкой порог не засчитывает "
                   "(протокол, раздел 6)."),
        ("Решение", "Строка таблицы раздела 10 протокола. Правила проверяются по порядку: меньше 5 завершённых "
                    "сессий на одной платформе — раунд не завершён; средний SUS ниже 50 — стоп; SUS ниже 68 "
                    "или три задачи и больше ниже порога — полный новый раунд; одна-две задачи ниже порога или "
                    "критическая ошибка в Т5, Т7, Т8, Т10 — исправить и проверить эти задачи; иначе — порог "
                    "пройден."),
        ("Источники", "Порог 68 и ключ подсчёта SUS — MeasuringU, https://measuringu.com/sus/; средняя оценка "
                      "SEQ — MeasuringU, https://measuringu.com/seq10/. Подробно — README набора, раздел 13."),
    ]
    r = 4
    for a, b in rows:
        if b is None:
            r += 1
            ws.cell(row=r, column=1, value=a).font = F_BLOCK
        else:
            ca = ws.cell(row=r, column=1, value=a)
            cb = ws.cell(row=r, column=2, value=b)
            ca.font = F_BOLD
            ca.alignment = WRAP
            cb.font = F_BASE
            cb.alignment = WRAP
            colors = {"голубой": "input", "белый": "white", "тёмно-синий": "navy", "зелёный": "green",
                      "розовый": "pink", "оранжевый": "amber", "серый": "gray"}
            if a in colors:
                ca.fill = FILL[colors[a]]
                ca.border = BOX
                if a == "тёмно-синий":
                    ca.font = F_HEAD
        r += 1
    widths(ws, {"A": 16, "B": 110})
    ws.freeze_panes = "A4"


def sheet_thresholds(wb):
    ws = wb.create_sheet("Пороги")
    title(ws, "Пороги раунда — гипотезы команды",
          "Значения можно поправить, только если изменится протокол research/usability-test.md.")
    for i, h in enumerate(["Показатель", "Значение", "Основание"]):
        put(ws, "%s3" % "ABC"[i], h, "head")
    rows = [
        ("Средний SUS: порог раунда, не ниже", 68, "протокол, разделы 6 и 8; MeasuringU [№" + NB + "55], [№" + NB + "56]"),
        ("Средний SUS: граница «стоп», ниже", 50, "протокол, разделы 8 и 10"),
        ("Средний SUS: зона «приемлемо», выше", 70, "протокол, раздел 8"),
        ("Медиана SEQ: ниже — задачу разбираем первыми", 5.5, "протокол, раздел 6; MeasuringU [№" + NB + "58]"),
        ("Минимум завершённых сессий на одной платформе", 5, "README набора, допущение Н-9"),
        ("Квота: деньги или платежи в двух банках и больше, не меньше", 3, "протокол, раздел 2; README набора, 3.1"),
        ("Квота: не ведёт бюджет, не меньше", 2, "протокол, раздел 2"),
        ("Квота: возраст 20–24, не меньше", 1, "протокол, раздел 2"),
        ("Квота: возраст 35–40, не меньше", 1, "протокол, раздел 2"),
    ]
    for k, (a, v, s) in enumerate(rows):
        r = 4 + k
        put(ws, "A%d" % r, a, "label")
        put(ws, "B%d" % r, v, "input", fmt="0.0" if isinstance(v, float) else "0")
        put(ws, "C%d" % r, s, "label")
    for i, h in enumerate(["Задача", "Допустимо неудач", "Критические ошибки недопустимы", "Основание"]):
        put(ws, "%s14" % "ABCD"[i], h, "head")
    for k, (t, name) in enumerate(TASKS):
        r = 15 + k
        put(ws, "A%d" % r, "%s. %s" % (t, name), "label")
        put(ws, "B%d" % r, ALLOWED_FAILS[t], "input", fmt="0")
        put(ws, "C%d" % r, "да" if t in CRIT_CONTROL else "нет", "input")
        if t in ("Т7", "Т8", "Т10"):
            basis = "протокол, раздел 6: ошибка стоит данных или денег, ориентир — 100" + NB + "% [№" + NB + "57]"
        else:
            basis = "протокол, раздел 6: не больше одной неудачи на задачу"
        put(ws, "D%d" % r, basis, "label")
    dv_list(ws, ["да", "нет"], "C15:C24", "да — критическая ошибка в задаче недопустима")
    dv_whole(ws, 0, 8, "B15:B24", "Допустимое число неудач на задачу")
    widths(ws, {"A": 52, "B": 12, "C": 18, "D": 70})
    ws.freeze_panes = "A4"


def sheet_participants(wb):
    ws = wb.create_sheet("Участники")
    title(ws, "Участники раунда",
          "Только коды, без имён. Отметки — из скринера и протокола сессии. Пустые ячейки — нет данных.")
    heads = ["Код", "Платформа", "Возрастная группа", "Два банка и больше", "Не ведёт бюджет",
             "Видел демо прошлой версии", "Сессия завершена"]
    for i, h in enumerate(heads):
        put(ws, "%s4" % get_column_letter(1 + i), h, "head")
    for k, code in enumerate(CODES):
        r = P_FIRST + k
        put(ws, "A%d" % r, code, "label", bold=True)
        for col in "BCDEFG":
            put(ws, "%s%d" % (col, r), None, "input")
    rng = lambda c: "%s%d:%s%d" % (c, P_FIRST, c, P_LAST)  # noqa: E731
    dv_list(ws, ["Android", "ПК"], rng("B"), "Платформа сессии")
    dv_list(ws, ["20–24", "25–29", "30–34", "35–40"], rng("C"), "Возрастная группа")
    for c in "DEFG":
        dv_list(ws, ["да", "нет"], rng(c), "да или нет")

    put(ws, "A15", "Квоты раунда (по завершённым сессиям)", "label", bold=True)
    for i, h in enumerate(["Квота", "Порог, не меньше", "Есть", "Итог"]):
        put(ws, "%s16" % "ABCD"[i], h, "head")
    quotas = [
        ("Два банка и больше", "Пороги!$B$9", 'COUNTIFS(Участники!$D$5:$D$12,"да",%s,"да")' % FLAG),
        ("Не ведёт бюджет", "Пороги!$B$10", 'COUNTIFS(Участники!$E$5:$E$12,"да",%s,"да")' % FLAG),
        ("Возраст 20–24", "Пороги!$B$11", 'COUNTIFS(Участники!$C$5:$C$12,"20–24",%s,"да")' % FLAG),
        ("Возраст 35–40", "Пороги!$B$12", 'COUNTIFS(Участники!$C$5:$C$12,"35–40",%s,"да")' % FLAG),
    ]
    for k, (a, thr, cnt) in enumerate(quotas):
        r = 17 + k
        put(ws, "A%d" % r, a, "label")
        put(ws, "B%d" % r, "=" + thr, fmt="0")
        put(ws, "C%d" % r, "=IF($B$25=0,\"%s\",%s)" % (NO_DATA, cnt), fmt="0")
        put(ws, "D%d" % r, '=IF(ISNUMBER(C%d),IF(C%d>=B%d,"выполнено","не выполнено"),"%s")'
            % (r, r, r, NO_DATA))
    put(ws, "A22", "Завершённые сессии", "label", bold=True)
    put(ws, "A23", "Android", "label")
    put(ws, "B23", '=COUNTIFS(Участники!$B$5:$B$12,"Android",%s,"да")' % FLAG, fmt="0")
    put(ws, "A24", "ПК", "label")
    put(ws, "B24", '=COUNTIFS(Участники!$B$5:$B$12,"ПК",%s,"да")' % FLAG, fmt="0")
    put(ws, "A25", "Всего завершено", "label")
    put(ws, "B25", '=COUNTIFS(%s,"да")' % FLAG, fmt="0")
    put(ws, "A26", "Видели демо прошлой версии (из завершённых)", "label")
    put(ws, "B26", '=COUNTIFS(Участники!$F$5:$F$12,"да",%s,"да")' % FLAG, fmt="0")
    status_colors(ws, "D17:D20")
    widths(ws, {"A": 34, "B": 14, "C": 18, "D": 18, "E": 16, "F": 18, "G": 16})
    ws.freeze_panes = "B5"


# Раскладка листа «Задачи»
BLOCKS = [
    ("итог", "Итог задачи: «успех», «с подсказкой», «неудача», «пропуск»"),
    ("время", "Время, с — от начала действия до ответа или завершения"),
    ("seq", "SEQ — целое от 1 (очень трудно) до 7 (очень легко)"),
    ("лишние", "Лишние действия — число переходов не туда с возвратом"),
    ("крит", "Критические ошибки — число, по списку из карточки задачи"),
]
BLOCK_FIRST = {}   # имя блока → первая строка участников
r0 = 4
for name, _ in BLOCKS:
    BLOCK_FIRST[name] = r0 + 1
    r0 += 10
SUM_TITLE = r0                 # 54
S = {}                          # имя итоговой строки → номер строки
SUM_ROWS = [
    ("done", "Завершённых сессий в расчёте"),
    ("ok", "Успех без подсказки"),
    ("hint", "Успех с подсказкой"),
    ("fail", "Неудача"),
    ("skip", "Пропуск"),
    ("blank", "Не заполнено у завершённых сессий"),
    ("n", "n — участники без пропуска"),
    ("xn", "Успех без подсказки, «x из n»"),
    ("share", "Доля успеха без подсказки"),
    ("fails", "Неудач для порога (n − успехов без подсказки)"),
    ("allowed", "Допустимо неудач (лист «Пороги»)"),
    ("verdict", "Итог по порогу"),
    ("tmed", "Время, медиана, с (попытки «успех»)"),
    ("tmin", "Время, минимум, с"),
    ("tmax", "Время, максимум, с"),
    ("seqmed", "SEQ, медиана"),
    ("seqflag", "SEQ ниже порога 5,5"),
    ("extra", "Лишние действия, среднее на участника"),
    ("crit", "Критические ошибки, сумма"),
    ("critflag", "Критические ошибки: контроль"),
]
for k, (key, _) in enumerate(SUM_ROWS):
    S[key] = SUM_TITLE + 1 + k
HELP_TITLE = SUM_TITLE + len(SUM_ROWS) + 2
HELP = {}
h0 = HELP_TITLE
for key in ("время", "seq", "лишние"):
    HELP[key] = h0 + 2
    h0 += 10


def sheet_tasks(wb):
    ws = wb.create_sheet("Задачи")
    title(ws, "Задачи Т1–Т10",
          "Строки — участники, столбцы — задачи. В расчёт идут только завершённые сессии (лист «Участники»).")
    put(ws, "A3", "Участник / показатель", "head")
    for t, (code, name) in zip(TCOLS, TASKS):
        put(ws, "%s3" % t, "%s. %s" % (code, name), "head")
    ws.row_dimensions[3].height = 42

    for name, label in BLOCKS:
        first = BLOCK_FIRST[name]
        c = ws.cell(row=first - 1, column=1, value=label)
        c.font = F_BLOCK
        for k, code in enumerate(CODES):
            r = first + k
            put(ws, "A%d" % r, code, "label", bold=True)
            for t in TCOLS:
                put(ws, "%s%d" % (t, r), None, "input", fmt="0" if name != "время" else "0.#")
        rng = "B%d:K%d" % (first, first + 7)
        if name == "итог":
            dv_list(ws, ["успех", "с подсказкой", "неудача", "пропуск"], rng,
                    "У — успех, П — с подсказкой, Н — неудача, ПР — пропуск")
        elif name == "время":
            dv_decimal(ws, 0, 3600, rng, "Секунды")
        elif name == "seq":
            dv_whole(ws, 1, 7, rng, "SEQ: целое от 1 до 7")
        else:
            dv_whole(ws, 0, 99, rng, "Целое число, 0 — если не было")

    ws.cell(row=SUM_TITLE, column=1, value="Итоги по задаче — формулы, не редактировать").font = F_BLOCK
    res = lambda t: "%s$%d:%s$%d" % (t, BLOCK_FIRST["итог"], t, BLOCK_FIRST["итог"] + 7)  # noqa: E731
    for key, label in SUM_ROWS:
        put(ws, "A%d" % S[key], label, "label")
    for i, t in enumerate(TCOLS):
        f = {}
        f["done"] = '=COUNTIFS(%s,"да")' % FLAG
        f["ok"] = '=COUNTIFS(%s,"да",%s,"успех")' % (FLAG, res(t))
        f["hint"] = '=COUNTIFS(%s,"да",%s,"с подсказкой")' % (FLAG, res(t))
        f["fail"] = '=COUNTIFS(%s,"да",%s,"неудача")' % (FLAG, res(t))
        f["skip"] = '=COUNTIFS(%s,"да",%s,"пропуск")' % (FLAG, res(t))
        f["blank"] = "={c}{d}-{c}{a}-{c}{b}-{c}{e}-{c}{g}".format(
            c=t, d=S["done"], a=S["ok"], b=S["hint"], e=S["fail"], g=S["skip"])
        f["n"] = "={c}{a}+{c}{b}+{c}{e}".format(c=t, a=S["ok"], b=S["hint"], e=S["fail"])
        f["xn"] = '=IF({c}{n}=0,"{nd}",{c}{a}&" из "&{c}{n})'.format(c=t, n=S["n"], a=S["ok"], nd=NO_DATA)
        f["share"] = '=IF({c}{n}=0,"{nd}",{c}{a}/{c}{n})'.format(c=t, n=S["n"], a=S["ok"], nd=NO_DATA)
        f["fails"] = '=IF({c}{n}=0,"{nd}",{c}{n}-{c}{a})'.format(c=t, n=S["n"], a=S["ok"], nd=NO_DATA)
        f["allowed"] = "=Пороги!$B$%d" % (15 + i)
        f["verdict"] = ('=IF({c}{n}=0,"{nd}",IF({c}{bl}>0,"не все отметки",'
                        'IF({c}{fs}<={c}{al},"пройден","ниже порога")))').format(
            c=t, n=S["n"], bl=S["blank"], fs=S["fails"], al=S["allowed"], nd=NO_DATA)
        th = "{c}{a}:{c}{b}".format(c=t, a=HELP["время"], b=HELP["время"] + 7)
        f["tmed"] = '=IF(COUNT({r})=0,"{nd}",MEDIAN({r}))'.format(r=th, nd=NO_DATA)
        f["tmin"] = '=IF(COUNT({r})=0,"{nd}",MIN({r}))'.format(r=th, nd=NO_DATA)
        f["tmax"] = '=IF(COUNT({r})=0,"{nd}",MAX({r}))'.format(r=th, nd=NO_DATA)
        sh = "{c}{a}:{c}{b}".format(c=t, a=HELP["seq"], b=HELP["seq"] + 7)
        f["seqmed"] = '=IF(COUNT({r})=0,"{nd}",MEDIAN({r}))'.format(r=sh, nd=NO_DATA)
        f["seqflag"] = ('=IF(ISNUMBER({c}{m}),IF({c}{m}<Пороги!$B$7,"разобрать первыми","нет"),"{nd}")'
                        ).format(c=t, m=S["seqmed"], nd=NO_DATA)
        eh = "{c}{a}:{c}{b}".format(c=t, a=HELP["лишние"], b=HELP["лишние"] + 7)
        f["extra"] = '=IF(COUNT({r})=0,"{nd}",AVERAGE({r}))'.format(r=eh, nd=NO_DATA)
        cr = "{c}${a}:{c}${b}".format(c=t, a=BLOCK_FIRST["крит"], b=BLOCK_FIRST["крит"] + 7)
        f["crit"] = '=IF({c}{n}+{c}{sk}=0,"{nd}",SUMIFS({r},{fl},"да"))'.format(
            c=t, n=S["n"], sk=S["skip"], r=cr, fl=FLAG, nd=NO_DATA)
        f["critflag"] = ('=IF(Пороги!$C${p}="да",IF(ISNUMBER({c}{s}),IF({c}{s}>0,"нарушено","нет"),"{nd}"),'
                         '"не контролируется")').format(p=15 + i, c=t, s=S["crit"], nd=NO_DATA)
        fmts = {"share": "0%", "tmed": "0.0", "tmin": "0.#", "tmax": "0.#", "seqmed": "0.0",
                "extra": "0.0"}
        for key, _ in SUM_ROWS:
            put(ws, "%s%d" % (t, S[key]), f[key], fmt=fmts.get(key, "0"),
                bold=key in ("xn", "verdict"))

    ws.cell(row=HELP_TITLE, column=1,
            value="Служебные ряды — не заполнять: значения только завершённых сессий, "
                  "пустая строка пропускается функциями медианы и среднего").font = F_MUTED
    helps = [
        ("время", "Время попыток с итогом «успех»",
         '=IF(AND(Участники!$G{r}="да",{c}{res}="успех",ISNUMBER({c}{v})),{c}{v},"")'),
        ("seq", "SEQ завершённых сессий",
         '=IF(AND(Участники!$G{r}="да",ISNUMBER({c}{v})),{c}{v},"")'),
        ("лишние", "Лишние действия завершённых сессий",
         '=IF(AND(Участники!$G{r}="да",ISNUMBER({c}{v})),{c}{v},"")'),
    ]
    for key, label, tpl in helps:
        first = HELP[key]
        ws.cell(row=first - 1, column=1, value=label).font = F_MUTED
        src = {"время": "время", "seq": "seq", "лишние": "лишние"}[key]
        for k, code in enumerate(CODES):
            r = first + k
            pr = P_FIRST + k
            c = ws.cell(row=r, column=1, value=code)
            c.font = F_MUTED
            for t in TCOLS:
                cell = ws["%s%d" % (t, r)]
                cell.value = tpl.format(r=pr, c=t, res=BLOCK_FIRST["итог"] + k, v=BLOCK_FIRST[src] + k)
                cell.font = F_MUTED
                cell.alignment = Alignment(horizontal="center")
    status_colors(ws, "B%d:K%d" % (S["verdict"], S["verdict"]))
    status_colors(ws, "B%d:K%d" % (S["seqflag"], S["seqflag"]))
    status_colors(ws, "B%d:K%d" % (S["critflag"], S["critflag"]))
    status_colors(ws, "B%d:K%d" % (S["xn"], S["xn"]))
    widths(ws, dict({"A": 46}, **{t: 15 for t in TCOLS}))
    ws.freeze_panes = "B4"


SUB = [
    ("Т5", "Верный ответ про личные данные"),
    ("Т5", "Верный ответ про файл"),
    ("Т8", "Назвал причину с датой"),
    ("Т8", "Назвал стоимость в рублях"),
    ("Т8", "Назвал бесплатный вариант"),
    ("Т8", "Назвал сумму и срок лимита"),
    ("Т9", "Сумма совпала с эталоном"),
    ("Т9", "Остаток в самый низкий день совпал"),
    ("Т10", "Ответ про свои деньги верен"),
    ("Т10", "Переплата по карте названа верно"),
    ("Т10", "Закрыл расчёт без выбора"),
    ("Т10", "Верный ответ на контрольный вопрос"),
]
SUB_COLS = [get_column_letter(2 + i) for i in range(len(SUB))]   # B..M


def sheet_subpoints(wb):
    ws = wb.create_sheet("Подпункты")
    title(ws, "Подпункты Т5, Т8, Т9, Т10",
          "«да» или «нет» по протоколу сессии; для разделов отчёта «Личные данные и импорт», "
          "«Предложение банка», «Сценарии „что будет, если…“».")
    put(ws, "A4", "Задача", "head")
    put(ws, "A5", "Участник / подпункт", "head")
    for c, (t, text) in zip(SUB_COLS, SUB):
        put(ws, "%s4" % c, t, "head")
        put(ws, "%s5" % c, text, "head")
    ws.row_dimensions[5].height = 56
    for k, code in enumerate(CODES):
        r = 6 + k
        put(ws, "A%d" % r, code, "label", bold=True)
        for c in SUB_COLS:
            put(ws, "%s%d" % (c, r), None, "input")
    dv_list(ws, ["да", "нет"], "B6:M13", "да или нет")
    put(ws, "A15", "Ответили «да»", "label")
    put(ws, "A16", "n — завершённые сессии с отметкой", "label")
    put(ws, "A17", "Итог, «x из n»", "label", bold=True)
    for c in SUB_COLS:
        rng = "%s$6:%s$13" % (c, c)
        put(ws, "%s15" % c, '=COUNTIFS(%s,"да",%s,"да")' % (FLAG, rng), fmt="0")
        put(ws, "%s16" % c, '=%s15+COUNTIFS(%s,"да",%s,"нет")' % (c, FLAG, rng), fmt="0")
        put(ws, "%s17" % c, '=IF({c}16=0,"{nd}",{c}15&" из "&{c}16)'.format(c=c, nd=NO_DATA), bold=True)
    status_colors(ws, "B17:M17")
    widths(ws, dict({"A": 34}, **{c: 15 for c in SUB_COLS}))
    ws.freeze_panes = "B6"


def contrib(r, first_col=2):
    """Вклады утверждений 1–10 в строке r: нечётные — ответ − 1, чётные — 5 − ответ."""
    parts = []
    for q in range(1, 11):
        c = get_column_letter(first_col + q - 1)
        parts.append("(%s%d-1)" % (c, r) if q % 2 else "(5-%s%d)" % (c, r))
    return "+".join(parts)


SUS_SUM = {}


def sheet_sus(wb):
    ws = wb.create_sheet("SUS")
    title(ws, "SUS — ответы участников",
          "Ответы на утверждения 1–10, целые от 1 до 5. Нечётные: ответ − 1; чётные: 5 − ответ; "
          "сумма вкладов × 2,5.")
    heads = ["Код"] + [str(q) for q in range(1, 11)] + ["Ответов", "Сумма вкладов", "Балл SUS",
                                                       "Сессия завершена", "В расчёте раунда"]
    for i, h in enumerate(heads):
        put(ws, "%s4" % get_column_letter(1 + i), h, "head")
    for k, code in enumerate(CODES):
        r = P_FIRST + k
        put(ws, "A%d" % r, code, "label", bold=True)
        for q in range(10):
            put(ws, "%s%d" % (get_column_letter(2 + q), r), None, "input", fmt="0")
        put(ws, "L%d" % r, "=COUNT(B%d:K%d)" % (r, r), fmt="0")
        put(ws, "M%d" % r, '=IF(L{r}=0,"нет ответов",IF(L{r}<10,"не все ответы",{s}))'.format(
            r=r, s=contrib(r)), fmt="0")
        put(ws, "N%d" % r, "=IF(ISNUMBER(M{r}),M{r}*2.5,M{r})".format(r=r), fmt="0.0", bold=True)
        put(ws, "O%d" % r, '=IF(Участники!$G{r}="да","да","нет")'.format(r=r))
        put(ws, "P%d" % r, '=IF(AND(O{r}="да",ISNUMBER(N{r})),N{r},"")'.format(r=r), fmt="0.0")
    dv_whole(ws, 1, 5, "B%d:K%d" % (P_FIRST, P_LAST), "Ответ: целое от 1 до 5")

    rows = [
        ("count", "Анкет с баллом в расчёте раунда", "=COUNT(P5:P12)", "0"),
        ("mean", "Средний SUS раунда", '=IF(B16=0,"%s",AVERAGE(P5:P12))' % NO_DATA, "0.0"),
        ("min", "Минимум", '=IF(B16=0,"%s",MIN(P5:P12))' % NO_DATA, "0.0"),
        ("max", "Максимум", '=IF(B16=0,"%s",MAX(P5:P12))' % NO_DATA, "0.0"),
        ("cmp", "Сравнение с порогом 68",
         '=IF(B16=0,"%s",IF(B17>=Пороги!$B$4,"не ниже порога 68","ниже порога 68"))' % NO_DATA, None),
        ("zone", "Зона (протокол, раздел 8)",
         '=IF(B16=0,"{nd}",IF(B17<Пороги!$B$5,"неприемлемо: ниже 50",IF(B17<Пороги!$B$4,'
         '"ниже среднего, «на грани приемлемого»",IF(B17>Пороги!$B$6,"«приемлемо»: порог пройден с запасом",'
         '"не ниже среднего: порог пройден"))))'.format(nd=NO_DATA), None),
    ]
    put(ws, "A15", "Итог SUS по раунду (только завершённые сессии)", "label", bold=True)
    for k, (key, label, f, fmt) in enumerate(rows):
        r = 16 + k
        SUS_SUM[key] = "SUS!$B$%d" % r
        put(ws, "A%d" % r, label, "label")
        put(ws, "B%d" % r, f, fmt=fmt, bold=True)
        ws.merge_cells("B%d:F%d" % (r, r)) if key in ("cmp", "zone") else None
    put(ws, "A23", "Среднее сравнивается с порогом без округления; на экране — до десятых. "
                   "Балл SUS — не процент.", "label")
    ws["A23"].font = F_MUTED
    status_colors(ws, "B16:B21")
    status_colors(ws, "M5:N12")
    widths(ws, dict({"A": 40, "L": 10, "M": 16, "N": 12, "O": 12, "P": 12},
                    **{get_column_letter(2 + q): 6 for q in range(10)}))
    ws.freeze_panes = "B5"


DECISIONS = [
    ("Отметки не внесены или внесены не полностью",
     NO_DATA),
    ("Меньше 5 завершённых сессий на одной платформе (допущение Н-9)",
     "Раунд не завершён: решение по таблице раздела 10 протокола не принимается."),
    ("SUS ниже 50",
     "Стоп: пересматриваем структуру главного экрана до включения тестовой группы пилота"),
    ("SUS от 50 до 68 или три задачи и больше ниже порога",
     "Дорабатываем экраны на этапах CJM с худшими показателями и проводим полный новый раунд"),
    ("SUS не ниже 68, но одна или две задачи ниже порога или есть критическая ошибка",
     "Исправляем этапы этих задач и проверяем только их на 3–5 новых участниках [№" + NB + "54]"),
    ("Средний SUS не ниже 68; в Т1–Т6 и Т9 не больше одной неудачи на задачу; в Т7, Т8 и Т10 нет неудач; "
     "нет критических ошибок в Т5, Т7, Т8, Т10",
     "Порог пройден: MVP v3 готов к включению тестовой группы пилота. На пилоте SUS повторяется анкетой "
     "в приложении по тем же правилам расчёта (docs/analytics/metrics.md, п. 2.10)"),
]


def sheet_decision(wb):
    ws = wb.create_sheet("Решение")
    title(ws, "Решение по раунду и сводка для отчёта",
          "Правила — протокол, раздел 10, проверяются по порядку сверху вниз. Только формулы.")
    put(ws, "A3", "Показатель", "head")
    put(ws, "B3", "Значение", "head")
    ind = [
        ("Завершённых сессий, Android", "=Участники!$B$23"),
        ("Завершённых сессий, ПК", "=Участники!$B$24"),
        ("Максимум на одной платформе", "=MAX(B4,B5)"),
        ("Раунд завершён (не меньше 5 на одной платформе)", '=IF(B6>=Пороги!$B$8,"да","нет")'),
        ("Анкет SUS с баллом", "=" + SUS_SUM["count"]),
        ("Средний SUS раунда", "=" + SUS_SUM["mean"]),
        ("Задач ниже порога", '=COUNTIF(Задачи!$B$%d:$K$%d,"ниже порога")' % (S["verdict"], S["verdict"])),
        ("Задач без данных или с пустыми отметками",
         '=COUNTIF(Задачи!$B${r}:$K${r},"{nd}")+COUNTIF(Задачи!$B${r}:$K${r},"не все отметки")'.format(
             r=S["verdict"], nd=NO_DATA)),
        ("Задач с критической ошибкой (Т5, Т7, Т8, Т10)",
         '=COUNTIF(Задачи!$B$%d:$K$%d,"нарушено")' % (S["critflag"], S["critflag"])),
    ]
    for k, (a, f) in enumerate(ind):
        r = 4 + k
        put(ws, "A%d" % r, a, "label")
        put(ws, "B%d" % r, f, fmt="0.0" if "Средний" in a else "0")
    # 4 Android, 5 ПК, 6 max, 7 завершён, 8 анкет, 9 средний, 10 ниже, 11 без данных, 12 крит
    put(ws, "A14", "Номер строки таблицы решений", "label")
    put(ws, "B14", '=IF(B4+B5=0,1,IF(B7="нет",2,IF(OR(B8=0,B11>0),1,IF(B9<Пороги!$B$5,3,'
                   'IF(OR(B9<Пороги!$B$4,B10>=3),4,IF(OR(B10>=1,B12>=1),5,6))))))', fmt="0")
    put(ws, "A15", "Итог раунда", "label", bold=True)
    put(ws, "B15", "=INDEX($B$29:$B$34,B14)", bold=True, align=WRAP)
    put(ws, "A16", "Решение", "label", bold=True)
    put(ws, "B16", "=INDEX($C$29:$C$34,B14)", bold=True, align=WRAP)
    ws.merge_cells("B15:F15")
    ws.merge_cells("B16:F16")
    ws.row_dimensions[15].height = 44
    ws.row_dimensions[16].height = 58
    for key, fill in ((1, "gray"), (2, "gray"), (3, "pink"), (4, "pink"), (5, "amber"), (6, "green")):
        ws.conditional_formatting.add("B15:B16", FormulaRule(formula=["$B$14=%d" % key], fill=FILL[fill]))

    put(ws, "A18", "Сводка для отчёта о раунде (протокол, раздел 11)", "label", bold=True)
    heads = ["Задача", "Успех без подсказки", "С подсказкой", "Неудачи", "Пропуски", "Итог по порогу",
             "Время, медиана, с", "SEQ, медиана", "Лишние действия, среднее", "Критические ошибки"]
    # строки 19–23 — SUS и квоты, 28–34 — таблица решений, 37–47 — задачи
    base = 37
    put(ws, "A36", "Задачи: итоги для отчёта", "label", bold=True)
    for i, h in enumerate(heads):
        put(ws, "%s%d" % (get_column_letter(1 + i), base), h, "head")
    keys = ["xn", "hint", "fail", "skip", "verdict", "tmed", "seqmed", "extra", "crit"]
    fmts = {"tmed": "0.0", "seqmed": "0.0", "extra": "0.0"}
    for k, (code, name) in enumerate(TASKS):
        r = base + 1 + k
        put(ws, "A%d" % r, "%s. %s" % (code, name), "label")
        for j, key in enumerate(keys):
            put(ws, "%s%d" % (get_column_letter(2 + j), r), "=Задачи!%s%d" % (TCOLS[k], S[key]),
                fmt=fmts.get(key, "0"))
    put(ws, "A19", "SUS: минимум", "label")
    put(ws, "B19", "=" + SUS_SUM["min"], fmt="0.0")
    put(ws, "A20", "SUS: максимум", "label")
    put(ws, "B20", "=" + SUS_SUM["max"], fmt="0.0")
    put(ws, "A21", "SUS: сравнение с порогом 68", "label")
    put(ws, "B21", "=" + SUS_SUM["cmp"])
    put(ws, "A22", "SUS: зона", "label")
    put(ws, "B22", "=" + SUS_SUM["zone"])
    ws.merge_cells("B21:F21")
    ws.merge_cells("B22:F22")
    put(ws, "A23", "Квоты: два банка и больше / не ведёт бюджет / 20–24 / 35–40", "label")
    put(ws, "B23", "=Участники!$D$17")
    put(ws, "C23", "=Участники!$D$18")
    put(ws, "D23", "=Участники!$D$19")
    put(ws, "E23", "=Участники!$D$20")

    put(ws, "A27", "Таблица решений (протокол, раздел 10; строки 1–2 — правила набора)", "label", bold=True)
    for i, h in enumerate(["№", "Итог раунда", "Решение"]):
        put(ws, "%s28" % "ABC"[i], h, "head")
    for k, (cond, text) in enumerate(DECISIONS):
        r = 29 + k
        put(ws, "A%d" % r, k + 1, fmt="0")
        put(ws, "B%d" % r, cond, "label")
        put(ws, "C%d" % r, text, "label")
        ws.merge_cells("C%d:F%d" % (r, r))
        ws.row_dimensions[r].height = 44
    status_colors(ws, "B19:F23")
    status_colors(ws, "F%d:F%d" % (base + 1, base + 10))
    status_colors(ws, "B%d:B%d" % (base + 1, base + 10))
    widths(ws, {"A": 46, "B": 30, "C": 16, "D": 14, "E": 14, "F": 18, "G": 14, "H": 12, "I": 14,
                "J": 14})
    ws.freeze_panes = "A4"


def sheet_check(wb):
    ws = wb.create_sheet("Проверка формулы")
    title(ws, "Проверка формулы SUS",
          "Три проверочные строки — не данные участников. Формула та же, что на листе «SUS».")
    heads = ["Проверка"] + [str(q) for q in range(1, 11)] + ["Сумма вкладов", "Балл SUS", "Ожидается",
                                                            "Результат"]
    for i, h in enumerate(heads):
        put(ws, "%s4" % get_column_letter(1 + i), h, "head")
    cases = [
        ("все ответы «3» — не данные участников", [3] * 10, 50),
        ("«5» на нечётных, «1» на чётных — не данные участников", [5, 1] * 5, 100),
        ("«1» на нечётных, «5» на чётных — не данные участников", [1, 5] * 5, 0),
    ]
    for k, (label, ans, exp) in enumerate(cases):
        r = 5 + k
        put(ws, "A%d" % r, label, "label")
        for q, v in enumerate(ans):
            put(ws, "%s%d" % (get_column_letter(2 + q), r), v, fmt="0")
        put(ws, "L%d" % r, "=" + contrib(r), fmt="0")
        put(ws, "M%d" % r, "=L%d*2.5" % r, fmt="0.0")
        put(ws, "N%d" % r, exp, fmt="0")
        put(ws, "O%d" % r, '=IF(M{r}=N{r},"совпало","ошибка")'.format(r=r), bold=True)
    status_colors(ws, "O5:O7")
    widths(ws, dict({"A": 50, "L": 14, "M": 11, "N": 11, "O": 12},
                    **{get_column_letter(2 + q): 5 for q in range(10)}))
    ws.freeze_panes = "B5"


def build(path):
    wb = Workbook()
    sheet_howto(wb)
    sheet_thresholds(wb)
    sheet_participants(wb)
    sheet_tasks(wb)
    sheet_subpoints(wb)
    sheet_sus(wb)
    sheet_decision(wb)
    sheet_check(wb)
    for ws in wb.worksheets:
        ws.sheet_view.showGridLines = False
        ws.sheet_properties.tabColor = NAVY
    wb.properties.title = "Калькулятор юзабилити-теста MVP v3"
    wb.properties.creator = "Команда Kaizen"
    wb.properties.lastModifiedBy = "Команда Kaizen"
    wb.calculation.fullCalcOnLoad = True
    wb.save(path)
    return path


if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, "sus-calculator.xlsx")
    print(build(out))
