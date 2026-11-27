#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Тестовые выписки для импорта: PDF разных макетов, CSV, негативные примеры и эталоны *.truth.json.

Все люди, документы, номера, организации и суммы вымышленные, суммы условные; банки не названы
(в документах — «Другой банк»). Эталон (*.truth.json) строится из тех же данных, что и файл:
операции, итоги, регулярные платежи, ожидаемый отчёт «Что мы удалили» и список ПДн (поле pii),
которых не должно быть в результате разбора.

Запуск из корня репозитория (без --write и --out результат пишется во временную папку, примеры в репозитории не меняются):
    python -X utf8 tools/fixtures/make_statements.py --help         # справка по ключам; неизвестный ключ — код 2
    python -X utf8 tools/fixtures/make_statements.py                # весь набор во временную папку (список файлов — в выводе)
    python -X utf8 tools/fixtures/make_statements.py --write        # весь набор в app/samples/statements; главный пример — из Chrome
    python -X utf8 tools/fixtures/make_statements.py --write --no-chrome   # без Chrome: PDF из Chrome не пересобираются
    python -X utf8 tools/fixtures/make_statements.py --write --only layout7  # только названные макеты, манифест дополняется
    python -X utf8 tools/fixtures/make_statements.py --out <папка>  # в другую папку
    python -X utf8 tools/fixtures/make_statements.py --write --with-encrypted  # пересобрать и PDF под паролем
    python -X utf8 tools/fixtures/make_statements.py --check-determinism       # собрать дважды во временные папки и сравнить SHA-256

Файлы воспроизводимы: у PDF постоянный /ID и постоянные метаданные (даты, программа), PDF из Chrome
после печати приводятся к тем же метаданным, случайные данные — от постоянного seed. Исключение — PDF
под паролем: шифрование AES-256 каждый раз берёт новые случайные ключ и векторы, поэтому этот файл
пересобирается только по флагу --with-encrypted (эталон к нему пишется всегда).

Нужно: PyMuPDF (pymupdf), шрифты DejaVu (берутся из matplotlib), для PDF из Chrome — playwright и Chrome.
Результат (с --write): app/samples/statements/*.pdf|*.csv|*.truth.json и manifest.json.
"""
import argparse
import datetime as dt
import hashlib
import json
import random
import sys
import tempfile
import textwrap
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = ROOT / 'app' / 'samples' / 'statements'
OUT = SAMPLES  # папка результата: задаёт main (--write, --out или временная папка); make_holdout.py задаёт свою
WITH_ENCRYPTED = False  # --with-encrypted: пересобрать PDF под паролем
NB = '\u00a0'
MINUS = '−'
TODAY = '2026-10-11'
D = dt.date


def font_dir():
    import matplotlib
    return Path(matplotlib.get_data_path()) / 'fonts' / 'ttf'


FONT_FILES = {'r': 'DejaVuSans.ttf', 'b': 'DejaVuSans-Bold.ttf', 'm': 'DejaVuSansMono.ttf'}

# ---------------------------------------------------------------------
# Форматирование
# ---------------------------------------------------------------------


def money(v, sign='none', sep=NB, cur=''):
    """Сумма по-русски: 13 500,00; sign: none | minus (только у списаний) | both (+/−) | plus (только у поступлений)."""
    kop = round(abs(v) * 100)
    r, k = divmod(kop, 100)
    s = f'{r:,}'.replace(',', sep) + f',{k:02d}'
    if sign in ('minus', 'both') and v < 0:
        s = MINUS + s
    if sign in ('plus', 'both') and v > 0:
        s = '+' + s
    return s + (f'{NB}{cur}' if cur else '')


def ddmmyyyy(d):
    return d.strftime('%d.%m.%Y')


MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
WEEKDAYS = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье']


def luhn_fix(prefix15):
    """Номер карты из 16 цифр с верной суммой Луна (последняя цифра — контрольная)."""
    digits = [int(c) for c in prefix15]
    total = 0
    for i, x in enumerate(reversed(digits)):
        if i % 2 == 0:
            x *= 2
            if x > 9:
                x -= 9
        total += x
    return prefix15 + str((10 - total % 10) % 10)


def luhn_ending(prefix12, last4):
    """Номер с заданными последними 4 цифрами и верной суммой Луна: подбираем 12-ю цифру."""
    for c in '0123456789':
        n = prefix12[:-1] + c + last4
        if luhn_ok(n):
            return n
    raise ValueError('no luhn')


def luhn_ok(n):
    total = 0
    for i, ch in enumerate(reversed(n)):
        x = int(ch)
        if i % 2:
            x *= 2
            if x > 9:
                x -= 9
        total += x
    return total % 10 == 0


def inn12(prefix10):
    d = [int(c) for c in prefix10]
    n11 = sum(w * x for w, x in zip([7, 2, 4, 10, 3, 5, 9, 4, 6, 8], d)) % 11 % 10
    d.append(n11)
    n12 = sum(w * x for w, x in zip([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8], d)) % 11 % 10
    return prefix10 + str(n11) + str(n12)


def group4(n):
    return ' '.join(n[i:i + 4] for i in range(0, len(n), 4))


# ---------------------------------------------------------------------
# Операции
# ---------------------------------------------------------------------

MERCHANTS = {
    'groceries': ('Продукты «Северный двор»', 5411, 'groceries', 'Супермаркеты'),
    'minimarket': ('Минимаркет «Огород»', 5411, 'groceries', 'Супермаркеты'),
    'cafe': ('Кофейня «Ветка»', 5814, 'cafe', 'Рестораны'),
    'pizza': ('Кафе «Анна Пицца»', 5812, 'cafe', 'Рестораны'),
    'faith': ('Кофейня «Вера и Надежда»', 5814, 'cafe', 'Рестораны'),
    'pharmacy': ('Аптека «Зелёный лист»', 5912, 'health', 'Аптеки'),
    'taxi': ('Такси «Попутчик»', 4121, 'transport', 'Такси'),
    'metro': ('Метро и автобусы: пополнение проездного', 4111, 'transport', 'Транспорт'),
    'market': ('Маркетплейс «Полка»', 5399, 'other', 'Маркетплейсы'),
    'fuel': ('АЗС «Дорожная»', 5541, 'auto', 'Топливо'),
    'shoes': ('Магазин обуви «Шаг»', 5661, 'clothes', 'Одежда и обувь'),
    'cinema': ('Кинотеатр «Октава»', 7832, 'entertainment', 'Развлечения'),
    'books': ('Книжный магазин «Переплёт»', 5942, 'education', 'Книги'),
    'diy': ('Строймаркет «Гвоздь»', 5200, 'home', 'Дом и ремонт'),
    'fitness': ('Фитнес-клуб «Пульс»', 7997, 'health', 'Спорт'),
    'bakery': ('Пекарня «Тёплый хлеб»', 5411, 'groceries', 'Супермаркеты'),
}


class Ops:
    """Список операций с ожидаемым результатом разбора и счётчиками ПДн в описаниях."""

    def __init__(self, seed):
        self.items = []
        self.rnd = random.Random(seed)

    def add(self, date, desc, amount, type_, category, cp, mcc=None, pii=None, bankcat='', time=None, extra=None):
        t = time or f'{self.rnd.randint(8, 21):02d}:{self.rnd.randint(0, 59):02d}'
        item = dict(date=date, time=t, desc=desc, amount=round(amount, 2), type=type_, category=category, cp=cp, mcc=mcc,
                    pii=dict(pii or {}), bankcat=bankcat)
        if extra:
            item.update(extra)
        self.items.append(item)
        return item

    def buy(self, date, key, amount, desc_fmt='Оплата товаров и услуг. {m}', **kw):
        name, mcc, cat, bankcat = MERCHANTS[key]
        return self.add(date, desc_fmt.format(m=name, mcc=mcc), -amount, 'card', cat, name, mcc=mcc, bankcat=bankcat, **kw)

    def sorted(self):
        return sorted(self.items, key=lambda x: (x['date'], x['time']))


def balances(ops, opening):
    out = []
    b = round(opening * 100)
    for o in ops:
        b += round(o['amount'] * 100)
        out.append(b / 100)
    return out


def pii_counts(ops, header):
    total = dict(header)
    for o in ops:
        for k, v in o['pii'].items():
            total[k] = total.get(k, 0) + v
    return {k: v for k, v in total.items() if v}


def truth_ops(ops):
    return [dict(date=o['date'].isoformat(), amount=o['amount'], type=o['type'], category=o['category'], counterparty=o['cp']) for o in ops]


def totals_of(ops):
    inc = round(sum(o['amount'] for o in ops if o['amount'] > 0), 2)
    exp = round(-sum(o['amount'] for o in ops if o['amount'] < 0), 2)
    return inc, exp


# ---------------------------------------------------------------------
# Люди (вымышленные) и шапки
# ---------------------------------------------------------------------

def person_pii(p):
    """Значения ПДн человека для поля pii эталона."""
    out = [dict(type='fio', value=p['fio'])]
    for k, t in [('short', 'fio'), ('latin', 'fio'), ('birth', 'birth_date'), ('passport', 'passport'), ('division', 'passport'),
                 ('street', 'address'), ('postcode', 'address'), ('inn', 'inn'), ('snils', 'snils'), ('phone', 'phone'),
                 ('email', 'email'), ('account', 'account'), ('card_full', 'card')]:
        if p.get(k):
            out.append(dict(type=t, value=p[k]))
    return out


ZORINA = dict(
    fio='Зорина Вера Тихоновна', short='Зорина В.Т.', latin='ZORINA VERA', birth='07.03.1994', passport='45 99 000123',
    division='770-001', postcode='125000', street='ул. Примерная, д. 7, кв. 15', inn=inn12('5001007322'),
    snils='112-233-445 95', phone='+7 (999) 000-12-34', email='vera.zorina@example.org', account='40817810000000004417',
    card_masked='2200 **** **** 4410', card_full=luhn_ending('220070123456', '4410'),
)


# ---------------------------------------------------------------------
# Главный пример: выписка другого банка за 01.07–10.10.2026 (сюжет демо)
# ---------------------------------------------------------------------

def story_ops(variant='pdf'):
    o = Ops(2026)
    p = ZORINA
    o.add(D(2026, 7, 1), 'Перевод между своими счетами', 20000, 'transfer', 'income', 'Перевод между своими счетами', bankcat='Переводы', time='09:05')
    # подписки, связь, комиссия, кредитная карта, подработка — регулярные
    for m in (7, 8, 9, 10):
        o.add(D(2026, m, 3), 'Оплата услуг связи 89990001234', -450, 'payment', 'utilities', 'Оплата услуг связи', bankcat='Мобильная связь', pii={'phone': 1})
        o.add(D(2026, m, 5), 'Онлайн-кинотеатр «Экран». Подписка', -299, 'card', 'subscriptions', 'Онлайн-кинотеатр «Экран»', mcc=4899, bankcat='Цифровые товары')
    for m in (7, 8, 9):
        o.add(D(2026, m, 12), 'Музыкальная подписка «Нота»', -169, 'card', 'subscriptions', 'Музыкальная подписка «Нота»', mcc=5815, bankcat='Цифровые товары')
    for m, amt in ((7, 7500), (8, 7800), (9, 7650)):
        o.add(D(2026, m, 15), 'Погашение задолженности по кредитной карте ••7731', -amt, 'payment', 'finance', 'Погашение кредитной карты ••7731', bankcat='Кредиты', time='10:00')
    for d, amt in ((D(2026, 7, 20), 13500), (D(2026, 8, 20), 12000), (D(2026, 9, 18), 15000)):
        o.add(d, 'Зачисление перевода от ООО «Студия Пиксель» по договору ГПХ № 1400000123', amt, 'income', 'income', 'ООО «Студия Пиксель»', bankcat='Пополнения', pii={'account': 1}, time='12:30')
    for m in (8, 9, 10):
        o.add(D(2026, m, 1), 'Плата за SMS-информирование', -79, 'fee', 'finance', 'Комиссия банка', bankcat='Комиссии', time='03:00')
    # кешбэк
    for m, amt in ((8, 86.40), (9, 112.70), (10, 97.10)):
        o.add(D(2026, m, 6), f'Начисление кешбэка за {["июль", "август", "сентябрь"][m - 8]}', amt, 'income', 'income', 'Кешбэк', bankcat='Кешбэк', time='06:00')
    # продукты раз в неделю, кафе, транспорт, аптека, маркетплейс
    week = [D(2026, 7, 2) + dt.timedelta(days=7 * i) for i in range(15)]
    amounts = [1340, 2610, 905.5, 1780, 2240, 1120, 3015.9, 1460, 990, 2875, 1615, 2330, 1205, 2790, 1880]
    for d, a in zip(week, amounts):
        if d <= D(2026, 10, 10):
            o.buy(d, 'groceries', a, desc_fmt='Оплата товаров и услуг. {m} 12345678 МОСКВА RUS. MCC {mcc}')
    for d, a in ((D(2026, 7, 4), 380), (D(2026, 7, 17), 420), (D(2026, 8, 2), 365), (D(2026, 8, 24), 510), (D(2026, 9, 13), 395), (D(2026, 10, 4), 445)):
        o.buy(d, 'cafe', a)
    o.buy(D(2026, 7, 25), 'pizza', 890)
    o.buy(D(2026, 9, 26), 'faith', 640)
    for d in (D(2026, 7, 8), D(2026, 8, 7), D(2026, 9, 8)):
        o.buy(d, 'metro', 1100)
    for d, a in ((D(2026, 7, 19), 640), (D(2026, 8, 29), 812), (D(2026, 10, 2), 577)):
        o.buy(d, 'taxi', a)
    for d, a in ((D(2026, 7, 14), 1260), (D(2026, 9, 2), 418.3)):
        o.buy(d, 'pharmacy', a)
    o.buy(D(2026, 8, 10), 'market', 2490)
    o.buy(D(2026, 9, 21), 'market', 1730)
    o.add(D(2026, 8, 14), 'Возврат покупки. Маркетплейс «Полка»', 1290, 'refund', 'other', 'Возврат: Маркетплейс «Полка»', mcc=5399, bankcat='Маркетплейсы')
    o.add(D(2026, 7, 26), 'Выдача наличных ATM 00123456 МОСКВА', -5000, 'cash', 'cash', 'Снятие наличных', mcc=6011, bankcat='Наличные')
    o.add(D(2026, 9, 8), 'Оплата ИП Петрова А.С. Цветы', -1490, 'card', 'other', 'ИП Цветы', mcc=5992, bankcat='Цветы', pii={'person_name': 1})
    # переводы людям и от людей
    o.add(D(2026, 7, 11), 'Перевод по СБП от Кузнецов Пётр Ильич', 5000, 'transfer', 'income', 'Перевод от физлица', bankcat='Переводы', pii={'person_name': 1})
    o.add(D(2026, 7, 28), 'Перевод для П. И. Кузнецова +7 (999) 000-12-34', -3000, 'transfer', 'transfers', 'Перевод физлицу', bankcat='Переводы', pii={'person_name': 1, 'phone': 1})
    o.add(D(2026, 8, 22), 'ПЕРЕВОД ОТ ГРОМОВ ИГОРЬ АНДРЕЕВИЧ', 2500, 'transfer', 'income', 'Перевод от физлица', bankcat='Переводы', pii={'person_name': 1})
    o.add(D(2026, 9, 7), 'Входящий перевод Дарья Олеговна М.', 700, 'transfer', 'income', 'Перевод от физлица', bankcat='Переводы', pii={'person_name': 1})
    o.add(D(2026, 9, 29), 'Перевод клиенту 999 000-12-34 Маргарита Л.', -1200, 'transfer', 'transfers', 'Перевод физлицу', bankcat='Переводы', pii={'person_name': 1, 'phone': 1})
    if variant == 'pdf':
        o.add(D(2026, 8, 21), f'Перевод с карты {group4(p["card_full"])} на карту ****9921 {p["short"]}', -10000, 'transfer', 'transfers', 'Перевод между своими счетами', bankcat='Переводы', pii={'card': 2, 'fio': 1})
    else:
        o.add(D(2026, 8, 21), 'Перевод между своими счетами на карту ****9921', -10000, 'transfer', 'transfers', 'Перевод между своими счетами', bankcat='Переводы', pii={'card': 1})
    return o.sorted()


STORY_PII_EXTRA = [
    dict(type='person_name', value='Кузнецов Пётр Ильич', tokens=['кузнецо']),
    dict(type='person_name', value='П. И. Кузнецова', tokens=['кузнецо']),
    dict(type='person_name', value='ГРОМОВ ИГОРЬ АНДРЕЕВИЧ', tokens=['громов', 'андреевич']),
    dict(type='person_name', value='Дарья Олеговна М.', tokens=['олеговн']),
    dict(type='person_name', value='Маргарита Л.', tokens=['маргарит']),
    dict(type='person_name', value='Петрова А.С.', tokens=['петрова']),
    dict(type='phone', value='89990001234'),
    dict(type='phone', value='999 000-12-34'),
    dict(type='account', value='1400000123'),
]
STORY_KEEP = ['ООО «Студия Пиксель»', 'Продукты «Северный двор»', 'Кофейня «Ветка»', 'Кафе «Анна Пицца»', 'Кофейня «Вера и Надежда»',
              'Аптека «Зелёный лист»', 'Такси «Попутчик»', 'Маркетплейс «Полка»', 'Онлайн-кинотеатр «Экран»', 'Музыкальная подписка «Нота»']
STORY_RECURRING = [
    dict(kind='side_income', direction='in', dayOfMonth=20, amount=13500, nextDate='2026-10-20', titleIncludes='Студия Пиксель'),
    dict(kind='loan', direction='out', dayOfMonth=15, amount=-7650, nextDate='2026-10-15', titleIncludes='Погашение кредитной карты'),
    dict(kind='subscription', direction='out', dayOfMonth=5, amount=-299, nextDate='2026-11-05'),
    dict(kind='subscription', direction='out', dayOfMonth=12, amount=-169, nextDate='2026-10-12'),
    dict(kind='bill', direction='out', dayOfMonth=3, amount=-450, nextDate='2026-11-03', titleIncludes='услуг связи'),
    dict(kind='fee', direction='out', dayOfMonth=1, amount=-79, nextDate='2026-11-01'),
    # проездной пополняется раз в месяц около 8-го (7–8 июля, августа, сентября); октябрьский повтор ещё может прийти
    dict(kind='payment', direction='out', dayOfMonth=8, amount=-1100, nextDate='2026-11-08', titleIncludes='проездного'),
]
STORY_HEADER_COUNTS = dict(fio=2, passport=1, birth_date=1, address=1, inn=1, snils=1, phone=1, email=1, card=1, account=1)
STORY_OPENING = 28750.00


def story_html(ops):
    p = ZORINA
    bal = balances(ops, STORY_OPENING)
    inc, exp = totals_of(ops)
    rows = []
    for o, b in zip(ops, bal):
        cls = 'pos' if o['amount'] > 0 else ''
        rows.append(f'<tr><td class="d">{ddmmyyyy(o["date"])}<br><span class="t">{o["time"]}</span></td><td>{esc(o["desc"])}</td>'
                    f'<td class="c">{esc(o["bankcat"])}</td><td class="s {cls}">{money(o["amount"], "both")}</td><td class="s">{money(b)}</td></tr>')
    head = f'''<div class="bank">Другой банк</div>
<h1>Выписка по счёту № {p["account"]}</h1>
<div>за период с 01.07.2026 по 10.10.2026</div>
<div class="meta">
<div>Клиент: {p["fio"]}</div>
<div>Дата рождения: {p["birth"]}</div>
<div>Паспорт РФ {p["passport"]}, выдан ГУ МВД России по г. Москве 12.05.2014, код подразделения {p["division"]}</div>
<div>Адрес регистрации: {p["postcode"]}, г. Москва,</div>
<div>{p["street"]}</div>
<div>ИНН {p["inn"]}&nbsp;&nbsp;&nbsp; СНИЛС {p["snils"]}</div>
<div>Телефон: {p["phone"]}&nbsp;&nbsp;&nbsp; E-mail: {p["email"]}</div>
<div>Карта {p["card_masked"]} {p["latin"]}</div>
<div>Валюта счёта: российский рубль</div>
<div>Входящий остаток на 01.07.2026: {money(STORY_OPENING)}&nbsp;₽</div>
</div>'''
    foot = f'''<div class="tot">
<div>Итого поступлений: {money(inc, "plus")}&nbsp;₽</div>
<div>Итого списаний: {money(-exp, "minus")}&nbsp;₽</div>
<div>Исходящий остаток на 10.10.2026: {money(bal[-1])}&nbsp;₽</div>
</div>
<p class="end">Выписка сформирована 11.10.2026 в 09:15. Документ сформирован автоматически и не требует подписи.</p>'''
    return f'''<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Выписка по счёту</title><style>
@page {{ size: A4; margin: 14mm 12mm 16mm 12mm; }}
body {{ font: 9pt Arial, sans-serif; color: #111; }}
.bank {{ font-weight: bold; font-size: 11pt; letter-spacing: .5px; }}
h1 {{ font-size: 13pt; margin: 6pt 0 2pt; }}
.meta {{ margin: 8pt 0 10pt; line-height: 1.35; }}
table {{ width: 100%; border-collapse: collapse; }}
thead th {{ text-align: left; font-weight: bold; border-bottom: 1px solid #444; padding: 4pt 3pt; }}
td {{ padding: 3pt; vertical-align: top; border-bottom: .5px solid #ccc; }}
td.d {{ width: 62pt; white-space: nowrap; }}
.t {{ color: #666; }}
td.c {{ width: 78pt; color: #444; }}
td.s, th.s {{ text-align: right; white-space: nowrap; width: 72pt; }}
td.pos {{ color: #0a6b2a; }}
tr {{ page-break-inside: avoid; }}
.tot {{ margin-top: 10pt; line-height: 1.4; font-weight: bold; }}
.end {{ color: #555; margin-top: 10pt; }}
</style></head><body>
{head}
<table><thead><tr><th>Дата</th><th>Описание операции</th><th>Категория</th><th class="s">Сумма, ₽</th><th class="s">Остаток, ₽</th></tr></thead>
<tbody>
{chr(10).join(rows)}
</tbody></table>
{foot}
</body></html>'''


def esc(s):
    return str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


# Постоянные метаданные тестовых PDF: дата — условная, программа — генератор тестовых выписок
FIXED_DATE = "D:20261001000000+03'00'"
FIXED_META = {'title': 'Выписка', 'author': '', 'subject': '', 'keywords': '', 'creator': 'fixtures', 'producer': 'fixtures',
              'creationDate': FIXED_DATE, 'modDate': FIXED_DATE}


def fixed_id(path):
    """Постоянный /ID файла: две половины из MD5 имени файла (у разных файлов — разные, от запуска к запуску — одинаковые)."""
    h = hashlib.md5(Path(path).name.encode('utf-8')).hexdigest().upper()
    return f'[<{h}><{h[::-1]}>]'


def save_fixed(doc, path, metadata=None, **kw):
    """Сохранить PDF воспроизводимо: постоянные метаданные (без XMP), постоянный /ID, без нового ID при записи."""
    meta = dict(FIXED_META)
    meta.update(metadata or {})
    doc.set_metadata(meta)
    try:
        doc.del_xml_metadata()
    except Exception:  # noqa: BLE001 — у нового документа XMP нет
        pass
    doc.xref_set_key(-1, 'ID', fixed_id(path))
    doc.save(str(path), garbage=3, deflate=True, no_new_id=True, **kw)


def print_html(html, pdf_path, header=''):
    """HTML → PDF печатью в Chrome (playwright page.pdf): шапка таблицы повторяется на каждой странице,
    внизу — «Страница N из M»; header — текст верхнего колонтитула на каждой странице.
    Chrome пишет в файл дату печати, свою версию и случайный идентификатор — после печати файл пересохраняется
    с постоянными метаданными и /ID (текст и раскладка страниц не меняются)."""
    from playwright.sync_api import sync_playwright
    tmp = pdf_path.with_suffix('.tmp.html')
    raw = pdf_path.with_suffix('.chrome.pdf')
    tmp.write_text(html, encoding='utf-8')
    head = f'<div style="font-size:7pt;width:100%;text-align:center;color:#555">{esc(header)}</div>' if header else '<div></div>'
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch(channel='chrome')
            pg = b.new_page()
            pg.goto(tmp.resolve().as_uri())
            pg.pdf(path=str(raw), format='A4', print_background=True, prefer_css_page_size=True, display_header_footer=True,
                   header_template=head,
                   footer_template='<div style="font-size:7pt;width:100%;text-align:center;color:#555">Страница <span class="pageNumber"></span> из <span class="totalPages"></span></div>')
            b.close()
        doc = pymupdf.open(str(raw))
        save_fixed(doc, pdf_path)
        doc.close()
    finally:
        tmp.unlink(missing_ok=True)
        raw.unlink(missing_ok=True)


def story_csv(ops):
    lines = ['Дата операции;Время;Карта;Описание;Категория;MCC;Сумма;Валюта;Статус']
    for o in ops:
        amt = f'{o["amount"]:.2f}'.replace('.', ',')
        lines.append(';'.join([ddmmyyyy(o['date']), o['time'], '*4410', csv_q(o['desc'], ';'), o['bankcat'], str(o['mcc'] or ''), amt, 'RUB', 'Исполнено']))
    # отклонённая операция — в разбор не попадает
    lines.insert(20, ';'.join(['14.07.2026', '19:40', '*4410', 'Оплата товаров и услуг. Аптека «Зелёный лист»', 'Аптеки', '5912', '-2100,00', 'RUB', 'Отклонено']))
    return '\ufeff' + '\r\n'.join(lines) + '\r\n'


def csv_q(s, delim):
    if any(ch in s for ch in (delim, '"', '\n')):
        return '"' + s.replace('"', '""') + '"'
    return s


# ---------------------------------------------------------------------
# PyMuPDF: страница, текст, перенос
# ---------------------------------------------------------------------

class Pdf:
    W, H = 595, 842

    def __init__(self):
        self.doc = pymupdf.open()
        fd = font_dir()
        self.paths = {k: str(fd / v) for k, v in FONT_FILES.items()}
        self.fonts = {k: pymupdf.Font(fontfile=v) for k, v in self.paths.items()}
        self.page = None

    def new_page(self):
        self.page = self.doc.new_page(width=self.W, height=self.H)
        self.used = set()
        return self.page

    def width(self, s, size=8.5, font='r'):
        return self.fonts[font].text_length(s, fontsize=size)

    def text(self, x, y, s, size=8.5, font='r', align='left', color=(0, 0, 0)):
        if not s:
            return
        w = self.width(s, size, font)
        if align == 'right':
            x -= w
        elif align == 'center':
            x -= w / 2
        if font not in self.used:  # шрифт — только на страницы, где он нужен (иначе не урезается при сохранении)
            self.page.insert_font(fontname='f' + font, fontfile=self.paths[font])
            self.used.add(font)
        self.page.insert_text((x, y), s, fontname='f' + font, fontsize=size, color=color)

    def wrap(self, s, width, size=8.5, font='r'):
        words, lines, cur = s.split(' '), [], ''
        for w in words:
            t = (cur + ' ' + w).strip()
            if cur and self.width(t, size, font) > width:
                lines.append(cur)
                cur = w
            else:
                cur = t
        if cur:
            lines.append(cur)
        return lines or ['']

    def save(self, path, **kw):
        meta = kw.pop('metadata', None)
        self.doc.subset_fonts()
        if kw.get('encryption'):
            # под паролем: AES-256 каждый раз берёт новые случайные ключ и векторы — файл не воспроизводим (см. --with-encrypted)
            self.doc.set_metadata({**FIXED_META, **(meta or {})})
            self.doc.save(str(path), garbage=3, deflate=True, **kw)
        else:
            save_fixed(self.doc, path, meta, **kw)
        self.doc.close()


class GlyphPdf(Pdf):
    """Альбомные страницы, где каждый символ — отдельный фрагмент текста, а порядок фрагментов на странице
    перемешан (так pdf.js не склеит их обратно в строки — как у генераторов отчётов, которые ставят каждую
    букву отдельно). После сохранения страницы можно повернуть: rotations — градусы для каждой страницы."""
    W, H = 842, 595

    def __init__(self, seed, rotations=()):
        super().__init__()
        self.rnd = random.Random(seed)
        self.glyphs = {}
        self.rotations = list(rotations)

    def new_page(self):
        page = super().new_page()
        self.glyphs[page.number] = []
        return page

    def text(self, x, y, s, size=8.5, font='r', align='left', color=(0, 0, 0)):
        if not s:
            return
        w = self.width(s, size, font)
        if align == 'right':
            x -= w
        elif align == 'center':
            x -= w / 2
        f = self.fonts[font]
        for i, ch in enumerate(s):
            if ch.strip():
                self.glyphs[self.page.number].append((x + f.text_length(s[:i], fontsize=size), y, ch, size, font))

    def save(self, path, **kw):
        for pno, glyphs in self.glyphs.items():
            page = self.doc[pno]
            self.rnd.shuffle(glyphs)
            tw = pymupdf.TextWriter(page.rect)
            for x, y, ch, size, font in glyphs:
                tw.append((x, y), ch, font=self.fonts[font], fontsize=size)
            tw.write_text(page)
        for pno, deg in enumerate(self.rotations):
            if pno < self.doc.page_count and deg:
                self.doc[pno].set_rotation(deg)
        super().save(path, **kw)


def header_lines(pdf, lines, y=48, size=8.5, gap=12.5):
    for item in lines:
        if isinstance(item, tuple):
            s, font, sz = item
        else:
            s, font, sz = item, 'r', size
        pdf.text(40, y, s, size=sz, font=font)
        y += gap if sz <= 9 else gap + 4
    return y


def table_pdf(path, header, cols, ops, cell, *, opening=None, footer=None, totals=None, end=None, row_gap=4.5,
              size=8.0, page_footer=None, desc_col=None, metadata=None, encrypt=None, pdf=None, page_total=None):
    """Таблица с переносом описаний, повтором шапки на каждой странице и колонтитулом.
    cols: [(заголовок, x0, x1, выравнивание)]; cell(op, balance) → список значений колонок.
    pdf — свой «писатель» страниц (например, GlyphPdf); по умолчанию обычный Pdf.
    page_total(операции страницы) → строка «Итого по странице» внизу каждой страницы таблицы."""
    pdf = pdf or Pdf()
    pdf.new_page()
    y = header_lines(pdf, header)
    bal = balances(ops, opening or 0)
    line_h = size * 1.25
    bottom = pdf.H - 60 - (line_h + 6 if page_total else 0)
    pages = []
    page_ops = []

    def draw_head(y0):
        for title, x0, x1, al in cols:
            parts = title.split('\n')
            for k, t in enumerate(parts):
                pdf.text(x1 if al == 'right' else x0, y0 + k * line_h, t, size=size, font='b', align=al)
        h = (max(len(c[0].split('\n')) for c in cols) - 1) * line_h
        pdf.page.draw_line((40, y0 + h + 4), (pdf.W - 40, y0 + h + 4), width=0.6)
        return y0 + h + line_h + 6

    y = draw_head(y + 6)
    pages.append(pdf.page)
    for o, b in zip(ops, bal):
        vals = cell(o, b)
        wrapped = []
        for (title, x0, x1, al), v in zip(cols, vals):
            if isinstance(v, list):
                wrapped.append(v)
            elif al == 'left':
                wrapped.append(pdf.wrap(v, x1 - x0, size))
            else:
                wrapped.append([v])
        n = max(len(w) for w in wrapped)
        if y + n * line_h > bottom:
            if page_total and page_ops:
                pdf.text(40, y + 2, page_total(page_ops), size=size, font='b')
            page_ops = []
            pdf.new_page()
            pages.append(pdf.page)
            y = draw_head(50)
        for (title, x0, x1, al), w in zip(cols, wrapped):
            for k, t in enumerate(w):
                pdf.text(x1 if al == 'right' else x0, y + k * line_h, t, size=size, align=al)
        y += n * line_h + row_gap
        page_ops.append(o)
    if page_total and page_ops:
        pdf.text(40, y + 2, page_total(page_ops), size=size, font='b')
        y += line_h + 4
    y += 8
    for s in (totals or []):
        if y > bottom:
            pdf.new_page()
            pages.append(pdf.page)
            y = 60
        pdf.text(40, y, s, size=size + 0.5, font='b')
        y += line_h + 3
    for s in (end or []):
        pdf.text(40, y + 6, s, size=size - 0.5, color=(0.3, 0.3, 0.3))
        y += line_h
    if page_footer:
        for i in range(len(pages)):
            pdf.page = pdf.doc.load_page(i)
            pdf.used = set()
            pdf.text(pdf.W / 2, pdf.H - 28, page_footer(i + 1, len(pages)), size=7, align='center', color=(0.35, 0.35, 0.35))
    save_kw = {}
    if encrypt:
        save_kw = dict(encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw=encrypt, owner_pw=encrypt + '-owner', permissions=int(pymupdf.PDF_PERM_PRINT | pymupdf.PDF_PERM_COPY))
    pdf.save(path, metadata=metadata, **save_kw) if metadata else pdf.save(path, **save_kw)
    return len(pages)


# ---------------------------------------------------------------------
# Макет 1: сумма со знаком и ₽, остаток, 3 страницы, колонтитул с ФИО, итоги в конце
# ---------------------------------------------------------------------

BELOVA = dict(fio='Белова-Сафина Елена Руслановна', short='Белова-Сафина Е. Р.', birth='14.02.1988', passport='4512 345678',
              postcode='630099', street='ул. Учебная, д. 12, кв. 3', phone='8 (913) 555-01-23', account='40817810400002231775')


def layout1():
    o = Ops(11)
    start = D(2026, 8, 1)
    o.add(D(2026, 8, 5), 'Перечисление заработной платы за июль ООО «Вектор Плюс»', 68400, 'income', 'income', 'ООО «Вектор Плюс»', time='11:00')
    o.add(D(2026, 8, 20), 'Аванс за август ООО «Вектор Плюс»', 30000, 'income', 'income', 'ООО «Вектор Плюс»', time='11:00')
    o.add(D(2026, 8, 2), 'Перевод Белова-Сафина Е.Р. со своего счёта', 5000, 'transfer', 'income', 'Перевод между своими счетами', pii={'fio': 1})
    o.add(D(2026, 8, 9), 'Перевод Петрову Петру Петровичу', -4500, 'transfer', 'transfers', 'Перевод физлицу', pii={'person_name': 1})
    o.add(D(2026, 8, 16), 'СБП Анна С.', 1200, 'transfer', 'income', 'Перевод от физлица', pii={'person_name': 1})
    o.add(D(2026, 8, 27), 'Платёж по номеру телефона +7 999 ***-**-34', -800, 'transfer', 'transfers', 'Перевод физлицу', pii={'phone': 1})
    o.add(D(2026, 8, 12), 'Комиссия за перевод', -30, 'fee', 'finance', 'Комиссия банка')
    o.add(D(2026, 8, 14), 'Снятие наличных в банкомате', -3000, 'cash', 'cash', 'Снятие наличных', mcc=6011)
    keys = ['groceries', 'minimarket', 'cafe', 'pharmacy', 'taxi', 'metro', 'fuel', 'shoes', 'cinema', 'books', 'diy', 'bakery', 'fitness', 'market']
    for i in range(38):
        d = start + dt.timedelta(days=(i * 31) // 38)
        k = keys[i % len(keys)]
        amt = round(o.rnd.uniform(150, 4200), 2) if k not in ('metro',) else 1100
        o.buy(d, k, amt, desc_fmt='Покупка. {m}' if i % 3 else 'Оплата товаров и услуг {m}')
    ops = o.sorted()
    opening = 12480.55
    bal = balances(ops, opening)
    inc, exp = totals_of(ops)
    header = [('Другой банк', 'b', 11), ('Выписка по счёту', 'b', 12), f'Номер счёта: {BELOVA["account"]}', 'Период: 01.08.2026 — 31.08.2026',
              f'Владелец счёта: {BELOVA["fio"]}', f'Дата рождения: {BELOVA["birth"]}', f'Паспорт: серия {BELOVA["passport"][:4]} номер {BELOVA["passport"][5:]}',
              f'Адрес: {BELOVA["postcode"]}, г. Новосибирск, {BELOVA["street"]}', f'Телефон: {BELOVA["phone"]}',
              f'Остаток на начало периода: {money(opening)}{NB}₽']
    cols = [('Дата', 40, 100, 'left'), ('Описание операции', 104, 395, 'left'), ('Сумма', 400, 470, 'right'), ('Остаток', 475, 555, 'right')]
    pages = table_pdf(OUT / 'layout-signed-pages.pdf', header, cols, ops,
                      lambda op, b: [ddmmyyyy(op['date']), op['desc'], money(op['amount'], 'minus', cur='₽'), money(b, cur='₽')],
                      opening=opening, size=8.0, row_gap=5,
                      totals=[f'Итого поступлений: {money(inc)}{NB}₽', f'Итого списаний: {money(exp)}{NB}₽', f'Остаток на конец периода: {money(bal[-1])}{NB}₽'],
                      end=['Выписка сформирована 01.09.2026'],
                      page_footer=lambda i, n: f'{BELOVA["short"]} · счёт ••1775 · стр. {i} из {n}',
                      metadata={'title': 'Выписка', 'author': BELOVA['fio'], 'subject': '', 'keywords': '', 'creator': 'fixtures', 'producer': 'fixtures'})
    header_counts = dict(account=1, fio=1 + pages, birth_date=1, passport=1, address=1, phone=1)
    truth = base_truth('layout-signed-pages.pdf', 'Сумма со знаком и ₽, остаток, несколько страниц с повтором шапки, колонтитул с ФИО, итоги в конце',
                       ops, header_counts, statement=dict(periodFrom='2026-08-01', periodTo='2026-08-31', accountMask='••1775', openingBalance=opening, closingBalance=bal[-1]),
                       totals=dict(totalsMatch=True, balanceChain=True),
                       pii=person_pii(BELOVA) + [dict(type='fio', value='Белова-Сафина', tokens=['белова-сафин', 'сафина']),
                                                 dict(type='person_name', value='Петрову Петру Петровичу', tokens=['петрович']),
                                                 dict(type='person_name', value='Анна С.'), dict(type='passport', value='345678')],
                       keep=['ООО «Вектор Плюс»', 'Продукты «Северный двор»', 'Фитнес-клуб «Пульс»'],
                       recurring=[])
    return truth


# ---------------------------------------------------------------------
# Макет 2: поступления и списания в разных колонках, итоги в шапке, ФИО заглавными
# ---------------------------------------------------------------------

GROMOVA = dict(fio='ГРОМОВА АЛИНА СЕРГЕЕВНА', passport='4599000123', snils='11223344595', email='алина@пример.рф',
               account='40817810700009876543', inn=inn12('7712345678'))


def layout2():
    o = Ops(22)
    for m in (6, 7, 8, 9):
        o.add(D(2026, m, 5), 'Заработная плата ООО «Ромашка-Сервис»', [52300, 52300, 54100, 52300][m - 6], 'income', 'income', 'ООО «Ромашка-Сервис»', time='10:15')
        o.add(D(2026, m, 1) + dt.timedelta(days=1), 'Перевод Петрову Петру Петровичу', -30000, 'transfer', 'transfers', 'Перевод физлицу', pii={'person_name': 1}, time='09:30')
        o.add(D(2026, m, 18), 'Оплата ЖКУ ЕИРЦ лицевой счёт 1234567890', -[6120.4, 5980.15, 6045.0, 6311.7][m - 6], 'payment', 'utilities', 'ЖКУ ЕИРЦ лицевой счёт', pii={'account': 1}, time='20:10')
    for d, k, a in [(D(2026, 6, 7), 'groceries', 2150), (D(2026, 6, 14), 'cafe', 760), (D(2026, 6, 21), 'fuel', 2500), (D(2026, 7, 3), 'groceries', 1830.6),
                    (D(2026, 7, 12), 'cinema', 900), (D(2026, 7, 27), 'pharmacy', 640), (D(2026, 8, 8), 'groceries', 2740), (D(2026, 8, 15), 'shoes', 5990),
                    (D(2026, 8, 30), 'taxi', 455), (D(2026, 9, 9), 'books', 1240), (D(2026, 9, 19), 'groceries', 1990.9), (D(2026, 9, 26), 'diy', 3400)]:
        o.buy(d, k, a, desc_fmt='Покупка {m}')
    o.add(D(2026, 8, 19), 'Оплата ГРОМОВА А.С. курсы английского языка', -4800, 'card', 'education', 'курсы английского языка', pii={'fio': 1})
    o.add(D(2026, 9, 3), 'Перевод от ГРОМОВОЙ АЛИНЫ СЕРГЕЕВНЫ', 15000, 'transfer', 'income', 'Перевод между своими счетами', pii={'fio': 1})
    o.add(D(2026, 7, 21), 'Оплата ИП Иванов И И', -650, 'card', 'other', 'ИП', pii={'person_name': 1})
    ops = o.sorted()
    opening = 8400.00
    bal = balances(ops, opening)
    inc, exp = totals_of(ops)
    header = [('ДРУГОЙ БАНК', 'b', 11), ('ВЫПИСКА ПО СЧЁТУ', 'b', 12), f'Счёт № {GROMOVA["account"]}', 'За период: с 01.06.2026 по 30.09.2026',
              f'ВЛАДЕЛЕЦ: {GROMOVA["fio"]}', f'Паспорт {GROMOVA["passport"]}', f'СНИЛС {GROMOVA["snils"]}   ИНН {GROMOVA["inn"]}', f'Эл. почта: {GROMOVA["email"]}',
              f'Остаток на начало периода: {money(opening)}', f'Поступления за период: {money(inc)}', f'Списания за период: {money(exp)}',
              f'Остаток на конец периода: {money(bal[-1])}']
    cols = [('Дата', 40, 100, 'left'), ('Наименование операции', 104, 400, 'left'), ('Поступление', 405, 478, 'right'), ('Списание', 482, 555, 'right')]
    table_pdf(OUT / 'layout-in-out.pdf', header, cols, ops,
              lambda op, b: [ddmmyyyy(op['date']), op['desc'], money(op['amount']) if op['amount'] > 0 else '', money(op['amount']) if op['amount'] < 0 else ''],
              opening=opening, size=8.0, end=['Документ сформирован 01.10.2026'])
    header_counts = dict(account=1, fio=1, passport=1, snils=1, inn=1, email=1)
    return base_truth('layout-in-out.pdf', 'Поступления и списания в разных колонках, итоги в шапке, ФИО заглавными, e-mail на кириллице',
                      ops, header_counts, statement=dict(periodFrom='2026-06-01', periodTo='2026-09-30', accountMask='••6543', openingBalance=opening, closingBalance=bal[-1]),
                      totals=dict(totalsMatch=True),
                      pii=person_pii(GROMOVA) + [dict(type='fio', value='ГРОМОВА А.С.', tokens=['громов']), dict(type='fio', value='ГРОМОВОЙ АЛИНЫ СЕРГЕЕВНЫ', tokens=['сергеевн']),
                                                 dict(type='person_name', value='Петрову Петру Петровичу', tokens=['петрович']), dict(type='person_name', value='Иванов И И', tokens=['иванов']),
                                                 dict(type='account', value='1234567890')],
                      keep=['ООО «Ромашка-Сервис»', 'ЖКУ ЕИРЦ лицевой счёт', 'Кинотеатр «Октава»'],
                      recurring=[dict(kind='salary', direction='in', dayOfMonth=5, amount=52300, nextDate='2026-11-05'),
                                 dict(kind='transfer', direction='out', dayOfMonth=2, amount=-30000, nextDate='2026-11-02'),
                                 dict(kind='bill', direction='out', dayOfMonth=18, amount=-6100, nextDate='2026-10-18')])


# ---------------------------------------------------------------------
# Макет 3: группы по датам («12 сентября 2026, суббота»), время у операций, «+» у поступлений, новые сверху
# ---------------------------------------------------------------------

SEMENOV = dict(fio='Семёнов Пётр Ильич', latin='SEMENOV PETR', phone='+7 916 123-45-67', card_masked='5536 91** **** 7788', account='40817810100000557788')


def layout3():
    o = Ops(33)
    start = D(2026, 9, 1)
    keys = ['groceries', 'cafe', 'taxi', 'bakery', 'pharmacy', 'metro', 'cinema', 'minimarket']
    for i in range(22):
        d = start + dt.timedelta(days=(i * 29) // 22)
        k = keys[i % len(keys)]
        o.buy(d, k, round(o.rnd.uniform(120, 2600), 2) if k != 'metro' else 1100, desc_fmt='{m}')
    o.add(D(2026, 9, 10), 'Зачисление заработной платы. ООО «Лесной проект»', 61200, 'income', 'income', 'ООО «Лесной проект»', time='10:41')
    o.add(D(2026, 9, 25), 'Аванс. ООО «Лесной проект»', 40000, 'income', 'income', 'ООО «Лесной проект»', time='10:41')
    o.add(D(2026, 9, 12), 'Перевод от Кузьмина Ольга Петровна', 2000, 'transfer', 'income', 'Перевод от физлица', pii={'person_name': 1}, time='18:20')
    o.add(D(2026, 9, 14), 'Перевод Семёнову П. И. на вклад', -10000, 'transfer', 'transfers', 'Перевод между своими счетами', pii={'fio': 1}, time='08:00')
    o.add(D(2026, 9, 20), 'Перевод для Белова-Сафина Е.Р.', -1500, 'transfer', 'transfers', 'Перевод физлицу', pii={'person_name': 1}, time='13:13')
    ops = o.sorted()
    pdf = Pdf()
    pdf.new_page()
    y = header_lines(pdf, [('Другой банк', 'b', 11), ('Выписка по карте', 'b', 12), f'Держатель карты: {SEMENOV["fio"]}',
                           f'Карта {SEMENOV["card_masked"]} {SEMENOV["latin"]}', f'Телефон для уведомлений: {SEMENOV["phone"]}',
                           'Период: с 1 по 30 сентября 2026 года'])
    y += 6
    pdf.text(40, y, 'Время', size=8, font='b')
    pdf.text(90, y, 'Описание', size=8, font='b')
    pdf.text(555, y, 'Сумма', size=8, font='b', align='right')
    pdf.page.draw_line((40, y + 4), (555, y + 4), width=0.6)
    y += 16
    by_date = {}
    for op in ops:
        by_date.setdefault(op['date'], []).append(op)
    for d in sorted(by_date, reverse=True):
        if y > Pdf.H - 80:
            pdf.new_page()
            y = 60
        pdf.text(40, y, f'{d.day} {MONTHS_GEN[d.month - 1]} {d.year}, {WEEKDAYS[d.weekday()]}', size=8.5, font='b')
        y += 14
        for op in sorted(by_date[d], key=lambda x: x['time'], reverse=True):
            if y > Pdf.H - 70:
                pdf.new_page()
                y = 60
            pdf.text(40, y, op['time'], size=8)
            for k, t in enumerate(pdf.wrap(op['desc'], 380, 8)):
                pdf.text(90, y + k * 10, t, size=8)
            amt = money(op['amount'], 'plus', cur='₽')
            pdf.text(555, y, amt, size=8, align='right', color=(0.05, 0.45, 0.2) if op['amount'] > 0 else (0, 0, 0))
            y += 10 * len(pdf.wrap(op['desc'], 380, 8)) + 5
        y += 4
    pdf.save(OUT / 'layout-date-groups.pdf')
    ops_truth = ops
    header_counts = dict(fio=2, card=1, phone=1)
    return base_truth('layout-date-groups.pdf', 'Даты заголовками групп, у операций только время, «+» у поступлений, новые операции сверху',
                      ops_truth, header_counts, statement=dict(periodFrom='2026-09-01', periodTo='2026-09-30', accountMask='••7788'),
                      totals=dict(totalsMatch=None),
                      pii=[dict(type='fio', value=SEMENOV['fio'], tokens=['семенов', 'семёнов']), dict(type='fio', value=SEMENOV['latin'], tokens=['semenov']),
                           dict(type='phone', value=SEMENOV['phone']), dict(type='person_name', value='Кузьмина Ольга Петровна', tokens=['кузьмин', 'петровн']),
                           dict(type='person_name', value='Белова-Сафина Е.Р.', tokens=['сафина'])],
                      keep=['ООО «Лесной проект»', 'Кофейня «Ветка»', 'Пекарня «Тёплый хлеб»'],
                      recurring=[])


# ---------------------------------------------------------------------
# Макет 4: две даты, описание второй строкой, суммы в валюте операции и в рублях
# ---------------------------------------------------------------------

SMIRNOVA = dict(fio='Смирнова Анна Сергеевна', birth='30.11.1990', address='603000, г. Нижний Новгород, ул. Звёздная, д. 4, кв. 101', account='40817810900000004321')


def layout4():
    o = Ops(44)
    rows = []
    plan = [
        (D(2026, 9, 2), 'Оплата. CLOUD STORAGE SERVICE, DUBLIN IRL. MCC 5818', -2.99, 'USD', -281.06, 'card', 'subscriptions', 'CLOUD STORAGE SERVICE', 5818),
        (D(2026, 9, 4), 'Оплата. Продукты «Северный двор», г. Нижний Новгород. MCC 5411', None, 'RUB', -1840.00, 'card', 'groceries', 'Продукты «Северный двор»', 5411),
        (D(2026, 9, 6), 'Оплата. HOTEL ALPINA, INNSBRUCK AUT. MCC 7011', -186.40, 'EUR', -18920.15, 'card', 'entertainment', 'HOTEL ALPINA', 7011),
        (D(2026, 9, 6), 'Комиссия за конвертацию', None, 'RUB', -189.20, 'fee', 'finance', 'Комиссия банка', None),
        (D(2026, 9, 8), 'Зачисление. Выплата по договору ООО «Северный ветер» дог. № 77/2026-К', None, 'RUB', 24500.00, 'income', 'income', 'ООО «Северный ветер»', None),
        (D(2026, 9, 9), 'Оплата. BOOKSHOP ONLINE, LONDON GBR. MCC 5942', -18.50, 'USD', -1739.37, 'card', 'education', 'BOOKSHOP ONLINE', 5942),
        (D(2026, 9, 11), 'Оплата. Кофейня «Ветка», г. Нижний Новгород. MCC 5814', None, 'RUB', -355.00, 'card', 'cafe', 'Кофейня «Ветка»', 5814),
        (D(2026, 9, 14), 'Возврат покупки. HOTEL ALPINA, INNSBRUCK AUT', 40.00, 'EUR', 4060.22, 'refund', 'entertainment', 'Возврат: HOTEL ALPINA', 7011),
        (D(2026, 9, 15), 'Оплата. АЗС «Дорожная», трасса М-7. MCC 5541', None, 'RUB', -2600.00, 'card', 'auto', 'АЗС «Дорожная»', 5541),
        (D(2026, 9, 17), 'Перевод по номеру телефона +7 (921) 300-40-50 Олег Р.', None, 'RUB', -2300.00, 'transfer', 'transfers', 'Перевод физлицу', None),
        (D(2026, 9, 20), 'Оплата. Аптека «Зелёный лист», г. Нижний Новгород. MCC 5912', None, 'RUB', -718.40, 'card', 'health', 'Аптека «Зелёный лист»', 5912),
        (D(2026, 9, 23), 'Оплата. Такси «Попутчик». MCC 4121', None, 'RUB', -412.00, 'card', 'transport', 'Такси «Попутчик»', 4121),
        (D(2026, 9, 25), 'Проценты на остаток по счёту', None, 'RUB', 312.48, 'income', 'income', 'Проценты на остаток', None),
        (D(2026, 9, 28), 'Оплата. CLOUD STORAGE SERVICE, DUBLIN IRL. MCC 5818', -2.99, 'USD', -280.11, 'card', 'subscriptions', 'CLOUD STORAGE SERVICE', 5818),
        (D(2026, 9, 29), 'Оплата. Маркетплейс «Полка». MCC 5399', None, 'RUB', -3270.00, 'card', 'other', 'Маркетплейс «Полка»', 5399),
    ]
    pii_map = {D(2026, 9, 17): {'phone': 1, 'person_name': 1}, D(2026, 9, 8): {'account': 1}}
    for d, desc, cur_amt, cur, rub, t, cat, cp, mcc in plan:
        item = o.add(d, desc, rub, t, cat, cp, mcc=mcc, pii=pii_map.get(d, {}) if t in ('transfer', 'income') else {})
        item['post'] = d + dt.timedelta(days=1 if d.weekday() < 4 else 3)
        item['cur'] = (money(cur_amt, 'minus') + NB + cur) if cur_amt is not None else (money(rub, 'minus') + NB + 'RUB')
    ops = o.sorted()
    opening = 31500.00
    bal = balances(ops, opening)
    pdf = Pdf()
    pdf.new_page()
    y = header_lines(pdf, [('Другой банк', 'b', 11), ('Выписка по счёту', 'b', 12), f'Клиент: {SMIRNOVA["fio"]}',
                           f'Дата рождения: {SMIRNOVA["birth"]}', f'Адрес проживания: {SMIRNOVA["address"]}',
                           f'Счёт: {SMIRNOVA["account"]}   Валюта счёта: RUB', 'Период выписки: 01.09.2026 — 30.09.2026',
                           f'Входящий остаток: {money(opening)} RUB'])
    y += 8
    heads = [('Дата\nоперации', 40, 'left'), ('Дата\nсписания', 110, 'left'), ('Сумма в валюте\nоперации', 300, 'right'), ('Сумма в валюте\nсчёта, RUB', 400, 'right'), ('Остаток,\nRUB', 555, 'right')]
    for t, x, al in heads:
        for k, part in enumerate(t.split('\n')):
            pdf.text(x, y + k * 10, part, size=8, font='b', align=al)
    pdf.page.draw_line((40, y + 15), (555, y + 15), width=0.6)
    y += 30
    for op, b in zip(ops, bal):
        pdf.text(40, y, ddmmyyyy(op['date']), size=8)
        pdf.text(110, y, ddmmyyyy(op['post']), size=8)
        pdf.text(300, y, op['cur'], size=8, align='right')
        pdf.text(400, y, money(op['amount'], 'minus'), size=8, align='right')
        pdf.text(555, y, money(b), size=8, align='right')
        for k, t in enumerate(pdf.wrap(op['desc'], 500, 7.5)):
            pdf.text(40, y + 11 + k * 9.5, t, size=7.5, color=(0.25, 0.25, 0.25))
        y += 11 + 9.5 * len(pdf.wrap(op['desc'], 500, 7.5)) + 7
    inc, exp = totals_of(ops)
    y += 6
    for s in (f'Обороты: поступления {money(inc)}, списания {money(exp)}', f'Исходящий остаток: {money(bal[-1])} RUB'):
        pdf.text(40, y, s, size=8.5, font='b')
        y += 13
    pdf.save(OUT / 'layout-two-dates-currency.pdf')
    header_counts = dict(fio=1, birth_date=1, address=1, account=1)
    return base_truth('layout-two-dates-currency.pdf', 'Две даты (операции и списания), описание второй строкой, суммы в валюте операции и в рублях',
                      ops, header_counts, statement=dict(periodFrom='2026-09-01', periodTo='2026-09-30', accountMask='••4321', openingBalance=opening, closingBalance=bal[-1]),
                      totals=dict(balanceChain=True),
                      pii=[dict(type='fio', value=SMIRNOVA['fio'], tokens=['смирнов', 'сергеевн']), dict(type='birth_date', value=SMIRNOVA['birth']),
                           dict(type='address', value='ул. Звёздная, д. 4, кв. 101', tokens=['звездная']), dict(type='address', value='603000'),
                           dict(type='account', value=SMIRNOVA['account']), dict(type='phone', value='+7 (921) 300-40-50'), dict(type='person_name', value='Олег Р.')],
                      keep=['CLOUD STORAGE SERVICE', 'HOTEL ALPINA', 'ООО «Северный ветер»'],
                      # выписка за месяц: подписка списана дважды (2 и 28 сентября) — кандидат «похоже на регулярное»
                      recurring=[dict(kind='subscription', direction='out', amount=-280.59, titleIncludes='CLOUD STORAGE SERVICE')])


# ---------------------------------------------------------------------
# Макет 5: моноширинный текст, «Дебет / Кредит», новые операции сверху
# ---------------------------------------------------------------------

ORLOV = dict(fio='Орлов Максим Витальевич', account='40817 810 5 0000 0003311', inn=inn12('7723456789'), phone='8-926-111-22-33')


def layout5():
    o = Ops(55)
    o.add(D(2026, 9, 30), 'Перечисление заработной платы ООО "Тихая гавань" за сентябрь', 58800, 'income', 'income', 'ООО «Тихая гавань»', time='12:00')
    o.add(D(2026, 9, 15), 'Аванс ООО "Тихая гавань" за сентябрь', 35000, 'income', 'income', 'ООО «Тихая гавань»', time='12:00')
    o.add(D(2026, 9, 3), 'Оплата по договору аренды. Перевод Маркову Ивану Сергеевичу', -38000, 'transfer', 'transfers', 'Перевод физлицу', pii={'person_name': 1}, time='09:00')
    o.add(D(2026, 9, 21), 'Погашение кредита по договору № 0099/2025-ПК', -12450.75, 'payment', 'finance', 'Платёж по кредиту', pii={'account': 1}, time='09:00')
    o.add(D(2026, 9, 26), 'Комиссия за обслуживание счёта', -150, 'fee', 'finance', 'Комиссия банка', time='09:00')
    for d, k, a in [(D(2026, 9, 1), 'groceries', 2260.4), (D(2026, 9, 5), 'fuel', 3000), (D(2026, 9, 9), 'pharmacy', 980), (D(2026, 9, 12), 'groceries', 3117.25),
                    (D(2026, 9, 18), 'cafe', 1450), (D(2026, 9, 24), 'diy', 7420), (D(2026, 9, 27), 'groceries', 1876.1), (D(2026, 9, 29), 'taxi', 690)]:
        o.buy(d, k, a, desc_fmt='Оплата по карте {m}')
    o.add(D(2026, 9, 10), 'Оплата услуг: телефон 8-926-111-22-33 мобильная связь', -600, 'payment', 'utilities', 'Оплата услуг связи', pii={'phone': 1}, time='09:00')
    ops = o.sorted()
    newest = list(reversed(ops))
    W = 92
    lines = ['                              ДРУГОЙ БАНК', '                         ВЫПИСКА ПО СЧЁТУ', '',
             f'Счёт:      {ORLOV["account"]}', f'Клиент:    {ORLOV["fio"]}', f'ИНН:       {ORLOV["inn"]}', f'Тел.:      {ORLOV["phone"]}',
             'Период:    01.09.2026 - 30.09.2026', '', 'Дата         Дебет          Кредит   Назначение платежа', '-' * W]
    for op in newest:
        deb = money(op['amount'], sep=' ') if op['amount'] < 0 else ''
        cre = money(op['amount'], sep=' ') if op['amount'] > 0 else ''
        parts = textwrap.wrap(op['desc'], 46)
        lines.append(f'{ddmmyyyy(op["date"])} {deb:>11} {cre:>15}   {parts[0]}')
        for part in parts[1:]:
            lines.append(' ' * 44 + part)
    inc, exp = totals_of(ops)
    lines += ['-' * W, f'Итого обороты:  {money(-exp, sep=" ")} {money(inc, sep=" "):>15}', '', 'Выписка сформирована 01.10.2026']
    pdf = Pdf()
    pdf.new_page()
    y = 50
    for s in lines:
        if y > Pdf.H - 50:
            pdf.new_page()
            y = 50
        pdf.text(36, y, s, size=7.5, font='m')
        y += 11
    pdf.save(OUT / 'layout-mono-debit-credit.pdf')
    header_counts = dict(account=1, fio=1, inn=1, phone=1)
    return base_truth('layout-mono-debit-credit.pdf', 'Моноширинный текст без линий, колонки «Дебет» и «Кредит», новые операции сверху',
                      ops, header_counts, statement=dict(periodFrom='2026-09-01', periodTo='2026-09-30', accountMask='••3311'),
                      totals=dict(totalsMatch=None),
                      pii=[dict(type='fio', value=ORLOV['fio'], tokens=['орлов', 'витальевич']), dict(type='account', value=ORLOV['account']), dict(type='inn', value=ORLOV['inn']),
                           dict(type='phone', value=ORLOV['phone']), dict(type='person_name', value='Маркову Ивану Сергеевичу', tokens=['марков', 'сергеевич']),
                           dict(type='account', value='0099/2025-ПК')],
                      keep=['ООО «Тихая гавань»', 'АЗС «Дорожная»', 'Строймаркет «Гвоздь»'],
                      recurring=[])


# ---------------------------------------------------------------------
# Макет 6: строки без шапки таблицы (дата … описание … сумма)
# ---------------------------------------------------------------------

KIM = dict(fio='Ким Даниил Олегович', snils='223-334-556 01')


def layout6():
    o = Ops(66)
    o.add(D(2026, 10, 1), 'Зачисление: ООО «Городские сети» выплата', 9800, 'income', 'income', 'ООО «Городские сети»', time='10:00')
    for d, k, a in [(D(2026, 10, 2), 'bakery', 240), (D(2026, 10, 3), 'groceries', 1310.5), (D(2026, 10, 4), 'taxi', 388), (D(2026, 10, 6), 'cinema', 700),
                    (D(2026, 10, 7), 'pharmacy', 455.9), (D(2026, 10, 8), 'groceries', 2044)]:
        o.buy(d, k, a, desc_fmt='{m}')
    o.add(D(2026, 10, 9), 'Перевод Ким Д.О. на свой счёт', -3000, 'transfer', 'transfers', 'Перевод между своими счетами', pii={'fio': 1})
    # последняя строка перед подвалом — покупка: если подвал приклеится к ней, имя исполнителя попадёт в название магазина
    o.buy(D(2026, 10, 10), 'pharmacy', 312.4, desc_fmt='{m}')
    ops = o.sorted()
    pdf = Pdf()
    pdf.new_page()
    y = header_lines(pdf, [('Другой банк', 'b', 11), ('Справка-выписка о движении средств по карте', 'b', 11), f'ФИО: {KIM["fio"]}', f'СНИЛС: {KIM["snils"]}',
                           'Период: 01.10.2026 – 10.10.2026'])
    y += 10
    for op in ops:
        pdf.text(40, y, ddmmyyyy(op['date']), size=8.5)
        pdf.text(110, y, op['desc'], size=8.5)
        pdf.text(555, y, money(op['amount'], 'both'), size=8.5, align='right')
        y += 14
    # подвал сразу под последней операцией: строка с подписью поля — не продолжение описания (имя исполнителя
    # не должно попасть в описание последней операции)
    pdf.text(40, y, 'Исполнитель: Петрова Анна', size=8.5)
    pdf.save(OUT / 'layout-lines.pdf')
    return base_truth('layout-lines.pdf', 'Строки без шапки таблицы: дата, описание и сумма со знаком, подвал с исполнителем под последней операцией',
                      ops, dict(fio=1, snils=1, person_name=1),
                      statement=dict(periodFrom='2026-10-01', periodTo='2026-10-10'), totals={},
                      pii=[dict(type='fio', value=KIM['fio'], tokens=['олегович']), dict(type='fio', value='Ким Д.О.'), dict(type='snils', value=KIM['snils']),
                           dict(type='person_name', value='Петрова Анна')],
                      keep=['ООО «Городские сети»', 'Пекарня «Тёплый хлеб»'], recurring=[])


# ---------------------------------------------------------------------
# Макет 7: альбомная выписка, сохранённая повёрнутой (страницы в разные стороны), каждый символ — отдельный
# фрагмент в перемешанном порядке, «Дата операции / Дата списания», узкая подпись над широкой колонкой
# описания (хвосты описаний заходят за середину между подписями), категория банка, итоги в конце
# ---------------------------------------------------------------------

LUKINA = dict(fio='Лукина Таисия Марковна', short='Лукина Т.М.', latin='LUKINA TAISIIA', birth='19.06.1992', phone='+7 (912) 404-55-66',
              email='t.lukina@example.net', account='40817810300000005209', card_masked='2202 20** **** 6633')


def layout7():
    o = Ops(99)
    emp = 'ООО «Горизонт-Логистик»'
    for d, desc, amt in ((D(2026, 8, 10), 'Заработная плата за июль', 46300), (D(2026, 8, 25), 'Аванс за август', 20000),
                         (D(2026, 9, 10), 'Заработная плата за август', 46300), (D(2026, 9, 25), 'Аванс за сентябрь', 20000)):
        o.add(d, f'{desc}. {emp}', amt, 'income', 'income', emp, bankcat='Зарплата', time='11:20')
    for d, amt in ((D(2026, 8, 18), 9500), (D(2026, 9, 18), 11000)):
        o.add(d, 'Зачисление по договору ГПХ № 2400000456 от ООО «Ясная линия» за вёрстку макетов', amt, 'income', 'income', 'ООО «Ясная линия»',
              bankcat='Пополнения', pii={'account': 1}, time='15:05')
    for d in (D(2026, 8, 5), D(2026, 9, 5)):
        o.add(d, 'Оплата услуг: домашний интернет и ТВ, лицевой счёт 550012345678', -890, 'payment', 'utilities', 'домашний интернет и ТВ',
              bankcat='Связь и интернет', pii={'account': 1}, time='09:10')
    for d in (D(2026, 8, 14), D(2026, 9, 14)):
        o.add(d, 'Погашение кредита по договору № 3300/2026-ПК', -6870, 'payment', 'finance', 'Платёж по кредиту', bankcat='Кредиты', pii={'account': 1}, time='10:00')
    for d in (D(2026, 8, 31), D(2026, 9, 30)):
        o.add(d, 'Плата за обслуживание карты', -99, 'fee', 'finance', 'Комиссия банка', bankcat='Комиссии', time='23:00')
    o.add(D(2026, 8, 3), 'Перевод по номеру телефона +7 (912) 345-67-89 Ирина К.', -2000, 'transfer', 'transfers', 'Перевод физлицу', bankcat='Переводы',
          pii={'phone': 1, 'person_name': 1})
    o.add(D(2026, 9, 21), 'Перевод от Соколов Артём Игоревич', 3500, 'transfer', 'income', 'Перевод от физлица', bankcat='Переводы', pii={'person_name': 1})
    o.add(D(2026, 9, 15), f'Перевод с карты на карту ****6633 {LUKINA["short"]}', -15000, 'transfer', 'transfers', 'Перевод между своими счетами',
          bankcat='Переводы', pii={'card': 1, 'fio': 1})
    o.add(D(2026, 8, 12), 'Снятие наличных в банкомате 00987654 ЕКАТЕРИНБУРГ', -3000, 'cash', 'cash', 'Снятие наличных', mcc=6011, bankcat='Наличные')
    o.add(D(2026, 8, 27), 'Возврат покупки. Магазин обуви «Шаг». MCC 5661', 2490, 'refund', 'clothes', 'Возврат: Магазин обуви «Шаг»', mcc=5661, bankcat='Возвраты')
    plan = [(D(2026, 8, 1), 'groceries', 1870.4), (D(2026, 8, 2), 'cafe', 455), (D(2026, 8, 6), 'pharmacy', 760), (D(2026, 8, 8), 'groceries', 2315),
            (D(2026, 8, 11), 'shoes', 2490), (D(2026, 8, 15), 'taxi', 530), (D(2026, 8, 16), 'groceries', 1640.9), (D(2026, 8, 20), 'fuel', 2800),
            (D(2026, 8, 22), 'cinema', 900), (D(2026, 8, 23), 'groceries', 2088), (D(2026, 8, 29), 'market', 3150), (D(2026, 9, 1), 'books', 1180),
            (D(2026, 9, 3), 'groceries', 1962.3), (D(2026, 9, 6), 'cafe', 610), (D(2026, 9, 9), 'pharmacy', 342.5), (D(2026, 9, 12), 'groceries', 2540),
            (D(2026, 9, 17), 'taxi', 465), (D(2026, 9, 19), 'groceries', 1499), (D(2026, 9, 24), 'market', 1275), (D(2026, 9, 26), 'cafe', 380)]
    for d, k, a in plan:
        o.buy(d, k, a, desc_fmt='Оплата товаров и услуг. {m} ЕКАТЕРИНБУРГ RUS. MCC {mcc}')
    ops = o.sorted()
    for op in ops:
        op['post'] = op['date'] + dt.timedelta(days=1 if op['date'].weekday() < 4 else 3)
    opening = 18500.00
    bal = balances(ops, opening)
    inc, exp = totals_of(ops)
    p = LUKINA
    header = [('Другой банк', 'b', 11), ('Выписка по счёту', 'b', 12), f'Клиент: {p["fio"]}', f'Дата рождения: {p["birth"]}',
              f'Телефон: {p["phone"]}   E-mail: {p["email"]}', f'Счёт: {p["account"]}   Карта: {p["card_masked"]} {p["latin"]}',
              'Период: с 01.08.2026 по 30.09.2026', f'Остаток на начало периода: {money(opening)}{NB}₽']
    cols = [('Дата\nоперации', 40, 98, 'left'), ('Дата\nсписания', 104, 162, 'left'), ('Описание операции', 170, 540, 'left'),
            ('Категория', 556, 640, 'left'), ('Сумма, ₽', 650, 728, 'right'), ('Остаток, ₽', 736, 802, 'right')]
    pages = table_pdf(OUT / 'layout-rotated-glyphs.pdf', header, cols, ops,
                      lambda op, b: [ddmmyyyy(op['date']), ddmmyyyy(op['post']), op['desc'], op['bankcat'], money(op['amount'], 'minus'), money(b)],
                      opening=opening, size=8.0, row_gap=5,
                      totals=[f'Итого поступлений: {money(inc)}{NB}₽', f'Итого списаний: {money(exp)}{NB}₽', f'Остаток на конец периода: {money(bal[-1])}{NB}₽'],
                      end=['Выписка сформирована 01.10.2026'], page_footer=lambda i, n: f'Страница {i} из {n}',
                      pdf=GlyphPdf(87, rotations=(90, 270, 90, 270)))
    assert pages >= 2, 'макет должен занимать несколько страниц'
    header_counts = dict(fio=2, birth_date=1, phone=1, email=1, account=1, card=1)
    return base_truth('layout-rotated-glyphs.pdf',
                      'Альбомная выписка, сохранённая повёрнутой; каждый символ — отдельный фрагмент в перемешанном порядке; дата операции и дата списания; '
                      'узкая подпись над широкой колонкой описания',
                      ops, header_counts, statement=dict(periodFrom='2026-08-01', periodTo='2026-09-30', accountMask='••5209', openingBalance=opening, closingBalance=bal[-1]),
                      totals=dict(totalsMatch=True, balanceChain=True),
                      pii=[dict(type='fio', value=p['fio'], tokens=['лукин', 'марковн']), dict(type='fio', value=p['short']), dict(type='fio', value=p['latin'], tokens=['lukin']),
                           dict(type='birth_date', value=p['birth']), dict(type='phone', value=p['phone']), dict(type='email', value=p['email']),
                           dict(type='account', value=p['account']), dict(type='card', value=p['card_masked']),
                           dict(type='person_name', value='Ирина К.'), dict(type='phone', value='+7 (912) 345-67-89'),
                           dict(type='person_name', value='Соколов Артём Игоревич', tokens=['соколов', 'игоревич']),
                           dict(type='account', value='2400000456'), dict(type='account', value='550012345678'), dict(type='account', value='3300/2026-ПК')],
                      keep=['ООО «Горизонт-Логистик»', 'ООО «Ясная линия»', 'Продукты «Северный двор»', 'Магазин обуви «Шаг»', 'Кинотеатр «Октава»'],
                      recurring=[dict(kind='salary', direction='in', dayOfMonth=10, amount=46300, nextDate='2026-11-10'),
                                 dict(kind='salary', direction='in', dayOfMonth=25, amount=20000, nextDate='2026-10-25'),
                                 dict(kind='side_income', direction='in', dayOfMonth=18, amount=10250, nextDate='2026-10-18', titleIncludes='Ясная линия'),
                                 dict(kind='bill', direction='out', dayOfMonth=5, amount=-890, nextDate='2026-11-05'),
                                 dict(kind='loan', direction='out', dayOfMonth=14, amount=-6870, nextDate='2026-10-14'),
                                 dict(kind='fee', direction='out', amount=-99)])


# ---------------------------------------------------------------------
# CSV в Windows-1251, запятая, кавычки, приход и расход, итоговая строка
# ---------------------------------------------------------------------

def csv_cp1251():
    o = Ops(77)
    o.add(D(2026, 10, 1), 'Поступление заработной платы, ООО "Вектор Плюс"', 41000, 'income', 'income', 'ООО «Вектор Плюс»', time='10:00')
    for d, k, a in [(D(2026, 10, 1), 'groceries', 1543.2), (D(2026, 10, 2), 'cafe', 410), (D(2026, 10, 3), 'metro', 1100), (D(2026, 10, 4), 'shoes', 4590),
                    (D(2026, 10, 5), 'pharmacy', 372.55), (D(2026, 10, 6), 'groceries', 2211), (D(2026, 10, 7), 'books', 890), (D(2026, 10, 8), 'fuel', 1800)]:
        o.buy(d, k, a, desc_fmt='Покупка, {m}')
    o.add(D(2026, 10, 9), 'Перевод клиенту "Смолина Т. А.", тел. 8-999-000-12-34', -1000, 'transfer', 'transfers', 'Перевод физлицу', pii={'person_name': 1, 'phone': 1})
    o.add(D(2026, 10, 9), 'Снятие наличных, банкомат 004512', -2000, 'cash', 'cash', 'Снятие наличных')
    ops = o.sorted()
    opening = 1500.0
    bal = balances(ops, opening)
    rows = ['"Дата","Описание операции","Приход","Расход","Остаток"']
    for op, b in zip(ops, bal):
        inc = f'{op["amount"]:.2f}'.replace('.', ',') if op['amount'] > 0 else ''
        exp = f'{-op["amount"]:.2f}'.replace('.', ',') if op['amount'] < 0 else ''
        rows.append(','.join(['"' + ddmmyyyy(op['date']) + '"', '"' + op['desc'].replace('"', '""') + '"', f'"{inc}"', f'"{exp}"', '"' + f'{b:.2f}'.replace('.', ',') + '"']))
    i, e = totals_of(ops)
    rows.append(','.join(['"Итого"', '""', '"' + f'{i:.2f}'.replace('.', ',') + '"', '"' + f'{e:.2f}'.replace('.', ',') + '"', '""']))
    (OUT / 'export-cp1251.csv').write_bytes(('\r\n'.join(rows) + '\r\n').encode('cp1251'))
    return base_truth('export-cp1251.csv', 'CSV в кодировке Windows-1251: запятая, кавычки, колонки «Приход» и «Расход», остаток, строка «Итого»',
                      # остатки на начало и конец не напечатаны — выводятся из колонки остатка (цепочка сходится)
                      ops, {}, statement=dict(periodFrom='2026-10-01', periodTo='2026-10-09', openingBalance=opening, closingBalance=bal[-1], balanceSource='column'),
                      totals=dict(totalsMatch=True, balanceChain=True),
                      pii=[dict(type='person_name', value='Смолина Т. А.', tokens=['смолин']), dict(type='phone', value='8-999-000-12-34')],
                      keep=['ООО «Вектор Плюс»', 'Магазин обуви «Шаг»'], recurring=[])


# ---------------------------------------------------------------------
# Печать HTML в Chrome: дата и время в одной ячейке, сумма в валюте операции, «Приход» / «Расход» / «Остаток»
# с уходом в минус, итоги по месяцам внутри таблицы и итог за период, колонтитул с ФИО на каждой странице
# ---------------------------------------------------------------------

KRAVTSOVA = dict(fio='Кравцова Ольга Дмитриевна', short='Кравцова О. Д.', passport='45 18 765432', phone='8 (921) 765-43-21',
                 email='o.kravtsova@example.com', account='40817810500000005521', inn=inn12('7801234567'))
MONTHS_NOM = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
CHROME_OPENING = 1250.00


def chrome_ops():
    o = Ops(303)
    for m, amt in ((7, 61200), (8, 61200), (9, 63450)):
        o.add(D(2026, m, 5), 'Зачисление заработной платы ООО «Кедр и партнёры»', amt, 'income', 'income', 'ООО «Кедр и партнёры»', time='10:05')
        o.add(D(2026, m, 15), 'Погашение задолженности по кредитной карте ••7731', -7500, 'payment', 'finance', 'Погашение кредитной карты ••7731', time='09:00')
    for d, usd, rub in ((D(2026, 7, 2), 2.99, 279.60), (D(2026, 8, 2), 2.99, 281.06), (D(2026, 9, 2), 2.99, 283.15)):
        o.add(d, 'Оплата. CLOUD STORAGE SERVICE, DUBLIN IRL. MCC 5818', -rub, 'card', 'subscriptions', 'CLOUD STORAGE SERVICE', mcc=5818, time='04:12',
              extra=dict(cur=money(-usd, 'minus') + NB + 'USD'))
    o.add(D(2026, 8, 21), 'Оплата. HOTEL ALPINA, INNSBRUCK AUT. MCC 7011', -15038.00, 'card', 'entertainment', 'HOTEL ALPINA', mcc=7011, time='16:40',
          extra=dict(cur=money(-146, 'minus') + NB + 'EUR'))
    o.add(D(2026, 8, 21), 'Комиссия за конвертацию', -150.38, 'fee', 'finance', 'Комиссия банка', time='16:41')
    o.add(D(2026, 8, 27), 'Возврат покупки. HOTEL ALPINA, INNSBRUCK AUT', 4112.40, 'refund', 'entertainment', 'Возврат: HOTEL ALPINA', mcc=7011, time='12:15',
          extra=dict(cur=money(40, 'minus') + NB + 'EUR'))
    # до первой зарплаты остаток уходит в минус: 1 250,00 → −2 310,00
    o.buy(D(2026, 7, 1), 'groceries', 1980.40, time='19:22')
    o.buy(D(2026, 7, 3), 'pharmacy', 845.00, time='13:05')
    o.buy(D(2026, 7, 4), 'taxi', 455.00, time='23:40')
    o.add(D(2026, 7, 10), 'Перевод по СБП от Кузнецов Пётр Ильич', 5000, 'transfer', 'income', 'Перевод от физлица', pii={'person_name': 1}, time='18:30')
    o.add(D(2026, 7, 18), 'Снятие наличных в банкомате', -3000, 'cash', 'cash', 'Снятие наличных', mcc=6011, time='12:00')
    o.add(D(2026, 7, 29), 'Оплата ИП Юрьева А.С. Цветы. MCC 5992', -1490, 'card', 'other', 'ИП Цветы', mcc=5992, pii={'person_name': 1}, time='17:45')
    o.add(D(2026, 8, 24), 'Перевод клиенту 999 000-12-34 Маргарита Л.', -1500, 'transfer', 'transfers', 'Перевод физлицу', pii={'phone': 1, 'person_name': 1}, time='21:10')
    o.add(D(2026, 9, 12), 'Перевод Кравцовой О. Д. на вклад', -10000, 'transfer', 'transfers', 'Перевод между своими счетами', pii={'fio': 1}, time='11:11')
    keys = ['groceries', 'minimarket', 'cafe', 'pizza', 'pharmacy', 'taxi', 'fuel', 'shoes', 'cinema', 'books', 'diy', 'bakery', 'market']
    for i in range(44):
        d = D(2026, 7, 6) + dt.timedelta(days=(i * 86) // 44)
        o.buy(d, keys[i % len(keys)], round(o.rnd.uniform(180, 4600), 2), desc_fmt='Оплата товаров и услуг. {m}' if i % 2 else 'Покупка. {m}. MCC {mcc}')
    return o.sorted()


def chrome_html(ops, pages_hint=''):
    p = KRAVTSOVA
    bal = balances(ops, CHROME_OPENING)
    inc, exp = totals_of(ops)
    rows = []
    for k, (op, b) in enumerate(zip(ops, bal)):
        cur = op.get('cur') or (money(op['amount'], 'minus') + NB + 'RUB')
        rows.append(f'<tr><td class="d">{ddmmyyyy(op["date"])} {op["time"]}</td><td>{esc(op["desc"])}</td><td class="s">{cur}</td>'
                    f'<td class="s">{money(op["amount"]) if op["amount"] > 0 else ""}</td><td class="s">{money(op["amount"]) if op["amount"] < 0 else ""}</td>'
                    f'<td class="s{" neg" if b < 0 else ""}">{money(b, "minus")}</td></tr>')
        if k == len(ops) - 1 or ops[k + 1]['date'].month != op['date'].month:
            month = [x for x in ops if x['date'].month == op['date'].month]
            mi, me = totals_of(month)
            rows.append(f'<tr class="sub"><td colspan="3">Итого за {MONTHS_NOM[op["date"].month - 1]} 2026</td><td class="s">{money(mi)}</td>'
                        f'<td class="s">{money(me)}</td><td></td></tr>')
    rows.append(f'<tr class="sub"><td colspan="3">Итого за период</td><td class="s">{money(inc)}</td><td class="s">{money(exp)}</td><td></td></tr>')
    return f'''<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Выписка по счёту</title><style>
@page {{ size: A4; margin: 16mm 11mm 16mm 11mm; }}
body {{ font: 8.5pt Arial, sans-serif; color: #111; }}
.bank {{ font-weight: bold; font-size: 11pt; }}
h1 {{ font-size: 12.5pt; margin: 6pt 0 2pt; }}
.meta {{ margin: 8pt 0 10pt; line-height: 1.35; }}
table {{ width: 100%; border-collapse: collapse; }}
thead th {{ text-align: left; font-weight: bold; border-bottom: 1px solid #444; padding: 4pt 3pt; vertical-align: bottom; }}
td {{ padding: 3pt; vertical-align: top; border-bottom: .5px solid #ccc; }}
td.d {{ width: 76pt; white-space: nowrap; }}
td.s, th.s {{ text-align: right; white-space: nowrap; width: 62pt; }}
td.neg {{ color: #a01010; }}
tr.sub td {{ font-weight: bold; background: #f1f3f6; }}
tr {{ page-break-inside: avoid; }}
.tot {{ margin-top: 10pt; font-weight: bold; }}
.end {{ color: #555; margin-top: 8pt; }}
</style></head><body>
<div class="bank">Другой банк</div>
<h1>Выписка по счёту № {p["account"]}</h1>
<div>Период: 01.07.2026 — 30.09.2026</div>
<div class="meta">
<div>Клиент: {p["fio"]}</div>
<div>Паспорт: {p["passport"]}</div>
<div>ИНН: {p["inn"]}</div>
<div>Телефон: {p["phone"]} · E-mail: {p["email"]}</div>
<div>Валюта счёта: российский рубль</div>
<div>Входящий остаток на 01.07.2026: {money(CHROME_OPENING)}&nbsp;₽</div>
</div>
<table><thead><tr><th>Дата и время</th><th>Описание операции</th><th class="s">Сумма в валюте операции</th><th class="s">Приход, ₽</th><th class="s">Расход, ₽</th><th class="s">Остаток, ₽</th></tr></thead>
<tbody>
{chr(10).join(rows)}
</tbody></table>
<div class="tot">Исходящий остаток на 30.09.2026: {money(bal[-1], "minus")}&nbsp;₽</div>
<p class="end">Выписка сформирована 01.10.2026 в 08:30. Документ сформирован автоматически и не требует подписи.</p>
</body></html>'''


def layout_chrome(render=True):
    ops = chrome_ops()
    bal = balances(ops, CHROME_OPENING)
    assert min(bal) < 0, 'остаток должен уходить в минус'
    path = OUT / 'layout-chrome-subtotals.pdf'
    p = KRAVTSOVA
    if render:
        print_html(chrome_html(ops), path, header=f'Выписка по счёту ••5521 · {p["fio"]}')
    else:
        reuse(path.name)
    with pymupdf.open(str(path)) as doc:
        pages = doc.page_count
    assert pages >= 3, f'ожидалось не меньше трёх страниц, получилось {pages}'
    header_counts = dict(fio=1 + pages, passport=1, inn=1, phone=1, email=1, account=1)
    return base_truth('layout-chrome-subtotals.pdf', 'Печать HTML в Chrome: дата и время в одной ячейке, сумма в валюте операции, приход, расход и остаток '
                      'с уходом в минус, итоги по месяцам внутри таблицы, колонтитул с ФИО на каждой странице',
                      ops, header_counts, statement=dict(periodFrom='2026-07-01', periodTo='2026-09-30', accountMask='••5521',
                                                         openingBalance=CHROME_OPENING, closingBalance=bal[-1]),
                      totals=dict(totalsMatch=True, balanceChain=True),
                      pii=person_pii(p) + [dict(type='fio', value='Кравцовой О. Д.', tokens=['кравцов']),
                                           dict(type='person_name', value='Кузнецов Пётр Ильич', tokens=['кузнецо']),
                                           dict(type='person_name', value='Юрьева А.С.', tokens=['юрьев']),
                                           dict(type='person_name', value='Маргарита Л.', tokens=['маргарит']), dict(type='phone', value='999 000-12-34'),
                                           dict(type='passport', value='765432')],
                      keep=['ООО «Кедр и партнёры»', 'CLOUD STORAGE SERVICE', 'HOTEL ALPINA', 'Продукты «Северный двор»', 'Кафе «Анна Пицца»'],
                      recurring=[dict(kind='salary', direction='in', dayOfMonth=5, amount=61200, nextDate='2026-11-05'),
                                 dict(kind='loan', direction='out', dayOfMonth=15, amount=-7500, nextDate='2026-10-15', titleIncludes='Погашение кредитной карты'),
                                 dict(kind='subscription', direction='out', dayOfMonth=2, amount=-281, nextDate='2026-11-02', titleIncludes='CLOUD STORAGE SERVICE')])


# ---------------------------------------------------------------------
# Десять страниц: дата и время в одной ячейке, сумма со знаком, остаток, «Итого по странице» внизу каждой страницы
# ---------------------------------------------------------------------

TARASOV = dict(fio='Тарасов Илья Романович', short='Тарасов И. Р.', account='40817810800000007208', phone='+7 (961) 222-33-44',
               postcode='344000', street='ул. Береговая, д. 21, кв. 9')
TEN_OPENING = 18340.25


def ten_pages_ops(n_buys):
    o = Ops(1010)
    for m, amt in ((7, 54800), (8, 54800), (9, 56300)):
        o.add(D(2026, m, 5), 'Зачисление заработной платы ООО «Волна»', amt, 'income', 'income', 'ООО «Волна»', time='10:30')
    for d in (D(2026, 7, 20), D(2026, 8, 20), D(2026, 9, 18)):
        o.add(d, 'Аванс по заработной плате ООО «Волна»', 25000, 'income', 'income', 'ООО «Волна»', time='10:30')
    for m in (7, 8, 9):
        o.add(D(2026, m, 1), 'Перевод Соколовой Н. В. за квартиру', -30000, 'transfer', 'transfers', 'Перевод физлицу', pii={'person_name': 1}, time='09:00')
        o.add(D(2026, m, 10), f'Оплата услуг связи {TARASOV["phone"]}', -600, 'payment', 'utilities', 'Оплата услуг связи', pii={'phone': 1}, time='07:15')
        o.add(D(2026, m, 12), 'Онлайн-кинотеатр «Экран». Подписка', -299, 'card', 'subscriptions', 'Онлайн-кинотеатр «Экран»', mcc=4899, time='03:00')
    for m, amt in ((7, 5840.15), (8, 5911.40), (9, 6020.80)):
        o.add(D(2026, m, 18), 'Оплата ЖКУ ЕИРЦ лицевой счёт 7700112233', -amt, 'payment', 'utilities', 'ЖКУ ЕИРЦ лицевой счёт', pii={'account': 1}, time='20:40')
    for d, amt in ((D(2026, 7, 6), 5000), (D(2026, 7, 23), 2000), (D(2026, 8, 30), 3500)):
        o.add(d, 'Снятие наличных в банкомате', -amt, 'cash', 'cash', 'Снятие наличных', mcc=6011)
    keys = ['groceries', 'minimarket', 'cafe', 'pizza', 'faith', 'pharmacy', 'taxi', 'fuel', 'shoes', 'cinema', 'books', 'diy', 'bakery', 'fitness', 'market']
    fmts = ['Оплата товаров и услуг. {m}', 'Покупка. {m}', 'Оплата {m} MCC {mcc}']
    for i in range(n_buys):
        d = D(2026, 7, 1) + dt.timedelta(days=(i * 92) // n_buys)
        # много мелких покупок: за три месяца траты не выходят за доходы
        o.buy(d, keys[(i * 7) % len(keys)], round(o.rnd.uniform(70, 560), 2), desc_fmt=fmts[i % 3])
    return o.sorted()


def layout_ten_pages(target_pages=10):
    path = OUT / 'layout-ten-pages.pdf'
    p = TARASOV
    n = 400
    for _ in range(40):
        ops = ten_pages_ops(n)
        bal = balances(ops, TEN_OPENING)
        inc, exp = totals_of(ops)
        header = [('Другой банк', 'b', 11), ('Выписка по счёту', 'b', 12), f'Счёт № {p["account"]}', 'Период: 01.07.2026 — 30.09.2026',
                  f'Владелец счёта: {p["fio"]}', f'Адрес регистрации: {p["postcode"]}, г. Ростов-на-Дону, {p["street"]}', f'Телефон: {p["phone"]}',
                  f'Остаток на начало периода: {money(TEN_OPENING)}{NB}₽']
        cols = [('Дата и время', 40, 128, 'left'), ('Описание операции', 132, 400, 'left'), ('Сумма, ₽', 405, 475, 'right'), ('Остаток, ₽', 480, 555, 'right')]

        def page_total(page_ops):
            pi, pe = totals_of(page_ops)
            return f'Итого по странице: поступления {money(pi)}, списания {money(pe)}'

        pages = table_pdf(path, header, cols, ops, lambda op, b: [f'{ddmmyyyy(op["date"])} {op["time"]}', op['desc'], money(op['amount'], 'both'), money(b, 'minus')],
                          opening=TEN_OPENING, size=8.0, row_gap=4.0, page_total=page_total,
                          totals=[f'Итого поступлений за период: {money(inc)}{NB}₽', f'Итого списаний за период: {money(exp)}{NB}₽',
                                  f'Остаток на конец периода: {money(bal[-1], "minus")}{NB}₽'],
                          end=['Выписка сформирована 01.10.2026'],
                          page_footer=lambda i, k: f'{p["short"]} · счёт ••7208 · стр. {i} из {k}')
        if pages == target_pages:
            break
        n += 12 if pages < target_pages else -5
    assert pages == target_pages, f'страниц {pages}, нужно {target_pages}'
    header_counts = dict(account=1, fio=1 + pages, address=1, phone=1)
    return base_truth('layout-ten-pages.pdf', 'Десять страниц: дата и время в одной ячейке, сумма со знаком, остаток, «Итого по странице» внизу каждой страницы',
                      ops, header_counts, statement=dict(periodFrom='2026-07-01', periodTo='2026-09-30', accountMask='••7208',
                                                         openingBalance=TEN_OPENING, closingBalance=bal[-1]),
                      totals=dict(totalsMatch=True, balanceChain=True),
                      pii=person_pii(p) + [dict(type='person_name', value='Соколовой Н. В.', tokens=['соколов']), dict(type='account', value='7700112233')],
                      keep=['ООО «Волна»', 'Онлайн-кинотеатр «Экран»', 'ЖКУ ЕИРЦ лицевой счёт', 'Кафе «Анна Пицца»', 'Кофейня «Вера и Надежда»'],
                      recurring=[dict(kind='salary', direction='in', dayOfMonth=5, amount=55000, nextDate='2026-11-05'),
                                 dict(kind='salary', direction='in', dayOfMonth=20, amount=25000, nextDate='2026-10-20'),
                                 dict(kind='transfer', direction='out', dayOfMonth=1, amount=-30000, nextDate='2026-11-01'),
                                 dict(kind='bill', direction='out', dayOfMonth=10, amount=-600, nextDate='2026-11-10', titleIncludes='услуг связи'),
                                 dict(kind='subscription', direction='out', dayOfMonth=12, amount=-299, nextDate='2026-10-12'),
                                 dict(kind='bill', direction='out', dayOfMonth=18, amount=-5900, nextDate='2026-10-18')])


# ---------------------------------------------------------------------
# CSV через «;»: переход через Новый год, новые операции сверху, дата и время в одной ячейке, сумма в валюте
# операции, итоги по месяцам внутри таблицы, ПДн в строках над таблицей
# ---------------------------------------------------------------------

TIKHONOV = dict(fio='Тихонов Арсений Львович', short='ТИХОНОВ А.Л.', phone='+7 912 345-67-89')
YEAR_END_OPENING = 4120.00


def csv_semicolon():
    o = Ops(404)
    t = TIKHONOV
    o.add(D(2026, 12, 15), 'Плата за обслуживание карты', -99, 'fee', 'finance', 'Комиссия банка', time='03:00:00')
    o.add(D(2026, 12, 25), 'Зачисление заработной платы ООО «Кедр и партнёры»', 64000, 'income', 'income', 'ООО «Кедр и партнёры»', time='10:02:11')
    o.add(D(2026, 12, 28), 'Премия по итогам года ООО «Кедр и партнёры»', 30000, 'income', 'income', 'ООО «Кедр и партнёры»', time='15:30:00')
    o.add(D(2026, 12, 29), f'Перевод от {t["short"]} со вклада', 15000, 'transfer', 'income', 'Перевод между своими счетами', pii={'fio': 1}, time='09:14:27')
    o.add(D(2026, 12, 30), 'Перевод по номеру телефона +7 922 111-00-99 Елена К.', -2500, 'transfer', 'transfers', 'Перевод физлицу',
          pii={'phone': 1, 'person_name': 1}, time='20:05:51')
    o.add(D(2026, 12, 30), 'Снятие наличных в банкомате', -10000, 'cash', 'cash', 'Снятие наличных', time='11:40:03')
    o.add(D(2026, 12, 31), 'Оплата. Продукты «Северный двор». MCC 5411', -5340.60, 'card', 'groceries', 'Продукты «Северный двор»', mcc=5411, time='23:58:10')
    o.add(D(2027, 1, 1), 'Оплата. Такси «Попутчик». MCC 4121', -890, 'card', 'transport', 'Такси «Попутчик»', mcc=4121, time='00:47:32')
    o.add(D(2027, 1, 3), 'Оплата. HOTEL ALPINA, INNSBRUCK AUT. MCC 7011', -24768.00, 'card', 'entertainment', 'HOTEL ALPINA', mcc=7011, time='14:05:00',
          extra=dict(cur=('-240,00', 'EUR')))
    o.add(D(2027, 1, 4), 'Оплата. CLOUD STORAGE SERVICE, DUBLIN IRL. MCC 5818', -302.40, 'card', 'subscriptions', 'CLOUD STORAGE SERVICE', mcc=5818, time='04:12:09',
          extra=dict(cur=('-2,99', 'USD')))
    o.add(D(2027, 1, 10), 'Возврат покупки. Маркетплейс «Полка»', 1290, 'refund', 'other', 'Возврат: Маркетплейс «Полка»', mcc=5399, time='12:00:00')
    keys = ['groceries', 'minimarket', 'cafe', 'pharmacy', 'taxi', 'fuel', 'cinema', 'books', 'bakery', 'market']
    for i in range(26):
        d = D(2026, 12, 15) + dt.timedelta(days=(i * 31) // 26)
        name, mcc, cat, _ = MERCHANTS[keys[i % len(keys)]]
        o.add(d, f'Оплата. {name}. MCC {mcc}', -round(o.rnd.uniform(150, 3800), 2), 'card', cat, name, mcc=mcc,
              time=f'{o.rnd.randint(8, 22):02d}:{o.rnd.randint(0, 59):02d}:{o.rnd.randint(0, 59):02d}')
    ops = o.sorted()
    bal = balances(ops, YEAR_END_OPENING)
    inc, exp = totals_of(ops)
    num = lambda v: f'{v:.2f}'.replace('.', ',')
    width = 7
    pad = lambda cells: ';'.join(cells + [''] * (width - len(cells)))
    lines = [pad(['Выписка по карте ••3388']), pad([f'Держатель карты: {t["fio"]}']), pad([f'Телефон: {t["phone"]}']),
             pad(['Период: 15.12.2026 — 14.01.2027']), pad([f'Входящий остаток на 15.12.2026: {num(YEAR_END_OPENING)}']),
             pad([f'Исходящий остаток на 14.01.2027: {num(bal[-1])}']), pad([]),
             'Дата и время операции;Описание операции;Сумма в валюте операции;Валюта операции;Приход, RUB;Расход, RUB;Остаток, RUB']
    body = []
    for k, (op, b) in enumerate(zip(ops, bal)):
        cur_amt, cur = op.get('cur') or (num(op['amount']), 'RUB')
        body.append(';'.join([f'{ddmmyyyy(op["date"])} {op["time"]}', csv_q(op['desc'], ';'), cur_amt, cur,
                              num(op['amount']) if op['amount'] > 0 else '', num(-op['amount']) if op['amount'] < 0 else '', num(b)]))
        if k == len(ops) - 1 or ops[k + 1]['date'].month != op['date'].month:
            mi, me = totals_of([x for x in ops if (x['date'].year, x['date'].month) == (op['date'].year, op['date'].month)])
            body.append(pad([f'Итого за {MONTHS_NOM[op["date"].month - 1]} {op["date"].year}', '', '', '', num(mi), num(me)]))
    # новые операции сверху: строки операций и итоги месяцев — в обратном порядке, итог месяца остаётся под своими строками
    blocks, cur_block = [], []
    for line in body:
        cur_block.append(line)
        if line.startswith('Итого за'):
            blocks.append(cur_block)
            cur_block = []
    newest = []
    for blk in reversed(blocks):
        newest += list(reversed(blk[:-1])) + [blk[-1]]
    lines += newest + [pad(['Итого за период', '', '', '', num(inc), num(exp)])]
    (OUT / 'export-semicolon-year-end.csv').write_text('\ufeff' + '\r\n'.join(lines) + '\r\n', encoding='utf-8', newline='')
    truth = base_truth('export-semicolon-year-end.csv', 'CSV через «;»: переход через Новый год, новые операции сверху, дата и время в одной ячейке, '
                       'сумма в валюте операции, итоги по месяцам внутри таблицы', ops, dict(fio=1, phone=1),
                       statement=dict(periodFrom='2026-12-15', periodTo='2027-01-14', openingBalance=YEAR_END_OPENING, closingBalance=bal[-1]),
                       totals=dict(totalsMatch=True, balanceChain=True),
                       pii=[dict(type='fio', value=t['fio'], tokens=['тихонов', 'львович']), dict(type='fio', value=t['short']), dict(type='phone', value=t['phone']),
                            dict(type='phone', value='+7 922 111-00-99'), dict(type='person_name', value='Елена К.')],
                       keep=['ООО «Кедр и партнёры»', 'HOTEL ALPINA', 'CLOUD STORAGE SERVICE', 'Продукты «Северный двор»'], recurring=[])
    truth['today'] = '2027-01-15'
    return truth


# ---------------------------------------------------------------------
# CSV через запятую: дата и время ISO, десятичная точка, кавычки, остаток уходит в минус, разметка и HTML-сущности
# в описаниях, строки «Итого поступлений» и «Итого списаний»
# ---------------------------------------------------------------------

OVERDRAFT_OPENING = 2000.00


def csv_comma():
    o = Ops(505)
    o.add(D(2026, 10, 1), 'Оплата. Продукты &quot;Северный двор&quot;', -1840.50, 'card', 'groceries', 'Продукты «Северный двор»', time='09:12:44')
    o.add(D(2026, 10, 2), 'Перевод Соколовой Н. В. за квартиру', -25000, 'transfer', 'transfers', 'Перевод физлицу', pii={'person_name': 1}, time='08:00:00')
    o.add(D(2026, 10, 2), 'Оплата <b>Книжный магазин «Переплёт»</b>', -1290, 'card', 'education', 'Книжный магазин «Переплёт»', time='19:31:05')
    o.add(D(2026, 10, 3), 'Оплата. Кофейня «Ветка», г. Казань', -355, 'card', 'cafe', 'Кофейня «Ветка»', time='08:41:17')
    o.add(D(2026, 10, 3), 'Комиссия за обслуживание счёта', -150, 'fee', 'finance', 'Комиссия банка', time='03:00:00')
    o.add(D(2026, 10, 5), 'Зачисление заработной платы ООО &laquo;Волна&raquo;', 61200, 'income', 'income', 'ООО «Волна»', time='10:30:00')
    o.add(D(2026, 10, 6), 'Оплата. Аптека «Зелёный лист» &amp; оптика', -718.40, 'card', 'health', 'Аптека «Зелёный лист»', time='13:22:40')
    o.add(D(2026, 10, 7), 'Оплата. Такси «Попутчик», поездка 12,4 км', -412, 'card', 'transport', 'Такси «Попутчик»', time='22:10:05')
    o.add(D(2026, 10, 8), 'Возврат покупки. Магазин обуви «Шаг»', 2990, 'refund', 'clothes', 'Возврат: Магазин обуви «Шаг»', time='15:00:00')
    o.add(D(2026, 10, 9), 'Оплата. Маркетплейс «Полка», заказ 1234-5678-9012', -3270, 'card', 'other', 'Маркетплейс «Полка»', pii={'account': 1}, time='11:47:51')
    o.add(D(2026, 10, 10), 'Оплата. АЗС «Дорожная»', -2600, 'card', 'auto', 'АЗС «Дорожная»', time='18:03:29')
    ops = o.sorted()
    bal = balances(ops, OVERDRAFT_OPENING)
    assert min(bal) < 0, 'остаток должен уходить в минус'
    inc, exp = totals_of(ops)
    q = lambda s: '"' + str(s).replace('"', '""') + '"'
    lines = [','.join(q(h) for h in ('Дата и время', 'Описание', 'Сумма', 'Валюта', 'Остаток'))]
    for op, b in zip(ops, bal):
        lines.append(','.join([q(f'{op["date"].isoformat()}T{op["time"]}'), q(op['desc']), q(f'{op["amount"]:.2f}'), q('RUB'), q(f'{b:.2f}')]))
    lines.append(','.join([q('Итого поступлений'), q(''), q(f'{inc:.2f}'), q('RUB'), q('')]))
    lines.append(','.join([q('Итого списаний'), q(''), q(f'{-exp:.2f}'), q('RUB'), q('')]))
    (OUT / 'export-comma-overdraft.csv').write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='')
    return base_truth('export-comma-overdraft.csv', 'CSV через запятую: дата и время ISO, десятичная точка, кавычки, остаток уходит в минус, '
                      'разметка и HTML-сущности в описаниях, строки «Итого поступлений» и «Итого списаний»', ops, {},
                      statement=dict(periodFrom='2026-10-01', periodTo='2026-10-10', openingBalance=OVERDRAFT_OPENING, closingBalance=bal[-1], balanceSource='column'),
                      totals=dict(totalsMatch=True, balanceChain=True),
                      pii=[dict(type='person_name', value='Соколовой Н. В.', tokens=['соколов']), dict(type='account', value='1234-5678-9012')],
                      keep=['ООО «Волна»', 'Книжный магазин «Переплёт»', 'Аптека «Зелёный лист»'], recurring=[])


# ---------------------------------------------------------------------
# CSV: одна колонка суммы и колонка «Валюта» — часть операций в долларах и евро, остаток в рублях.
# Сумма в рублях — по разнице остатков; операция в валюте без остатка не добавляется (причина «валюта»)
# ---------------------------------------------------------------------

FOMICHEVA = dict(fio='Фомичёва Дарья Олеговна')
CURRENCY_OPENING = 9000.00


def csv_currency():
    o = Ops(606)
    # (дата, описание, сумма в выписке, валюта, сумма в рублях, остаток показан, тип, категория, контрагент, ПДн)
    rows = [
        (D(2026, 9, 1), 'Зачисление заработной платы ООО «Северный ветер»', '52 000,00', 'RUB', 52000, True, 'income', 'income', 'ООО «Северный ветер»', None),
        (D(2026, 9, 2), 'Оплата. Продукты «Северный двор»', '-1 850,40', 'RUB', -1850.40, True, 'card', 'groceries', 'Продукты «Северный двор»', None),
        (D(2026, 9, 3), 'Оплата. Онлайн-кинотеатр «Экран»', '-2,99', 'USD', -302.40, True, 'card', 'subscriptions', 'Онлайн-кинотеатр «Экран»', None),
        (D(2026, 9, 5), 'Оплата. Гостиница «Альпийский двор»', '-150,00', 'EUR', -14300.00, True, 'card', 'entertainment', 'Гостиница «Альпийский двор»', None),
        (D(2026, 9, 6), 'Оплата. Кофейня «Ветка»', '-320,00', 'RUB', -320, True, 'card', 'cafe', 'Кофейня «Ветка»', None),
        # в валюте и без остатка: сумму в рублях узнать не из чего — строка не добавляется
        (D(2026, 9, 8), 'Оплата. Книжный магазин «Переплёт»', '-12,50', 'USD', -1160.00, False, None, None, None, None),
        (D(2026, 9, 9), 'Оплата. Аптека «Зелёный лист»', '-640,00', 'RUB', -640, True, 'card', 'health', 'Аптека «Зелёный лист»', None),
        (D(2026, 9, 10), 'Возврат покупки. Онлайн-кинотеатр «Экран»', '2,99', 'USD', 302.40, True, 'refund', 'subscriptions', 'Возврат: Онлайн-кинотеатр «Экран»', None),
        (D(2026, 9, 12), 'Оплата. Такси «Попутчик»', '-450,00', 'RUB', -450, True, 'card', 'transport', 'Такси «Попутчик»', None),
        (D(2026, 9, 13), 'Перевод по номеру телефона +7 905 444-12-21, получатель Олег Т.', '-1 500,00', 'RUB', -1500, True, 'transfer', 'transfers', 'Перевод физлицу',
         {'phone': 1, 'person_name': 1}),
    ]
    num = lambda v: f'{v:,.2f}'.replace(',', ' ').replace('.', ',')  # noqa: E731
    lines = ['Выписка по карте ••5307', f'Держатель карты: {FOMICHEVA["fio"]}', 'Период: 01.09.2026 — 30.09.2026', 'Валюта счёта: RUB', '',
             'Дата операции;Описание операции;Сумма;Валюта;Остаток']
    bal = CURRENCY_OPENING
    for d, desc, amt, cur, rub, shown, type_, cat, cp, pii in rows:
        bal = round(bal + rub, 2)
        lines.append(';'.join([ddmmyyyy(d), desc, amt, cur, num(bal) if shown else '']))
        if type_:
            o.add(d, desc, rub, type_, cat, cp, pii=pii)
    (OUT / 'export-currency-column.csv').write_text('\ufeff' + '\r\n'.join(lines) + '\r\n', encoding='utf-8', newline='')
    ops = o.sorted()
    truth = base_truth('export-currency-column.csv', 'CSV: одна колонка суммы и колонка «Валюта» — доллары и евро при рублёвом остатке; '
                       'сумма в рублях — по разнице остатков, операция в валюте без остатка не добавляется',
                       ops, dict(fio=1), statement=dict(periodFrom='2026-09-01', periodTo='2026-09-30', accountMask='••5307',
                                                        openingBalance=CURRENCY_OPENING, closingBalance=bal, balanceSource='column'),
                       totals=dict(balanceChain=True),
                       pii=[dict(type='fio', value=FOMICHEVA['fio'], tokens=['фомичев', 'олеговн']), dict(type='phone', value='+7 905 444-12-21'),
                            dict(type='person_name', value='Олег Т.', tokens=[])],
                       keep=['ООО «Северный ветер»', 'Онлайн-кинотеатр «Экран»', 'Гостиница «Альпийский двор»'], recurring=[])
    truth['skipped'] = dict(currency=1)
    return truth


def negative_blank():
    """Пустой PDF: одна страница без текста и изображений."""
    p = Pdf()
    p.new_page()
    p.save(OUT / 'negative-blank.pdf')
    return dict(file='negative-blank.pdf', title='Пустой PDF: страница без текста и изображений', expect=dict(ok=False, error='empty'), pii=[])


# ---------------------------------------------------------------------
# Пароль: тот же формат, что макет 1, файл защищён паролем 2468
# ---------------------------------------------------------------------

def encrypted():
    o = Ops(88)
    o.add(D(2026, 9, 10), 'Зачисление заработной платы ООО «Вектор Плюс»', 47000, 'income', 'income', 'ООО «Вектор Плюс»', time='10:00')
    for d, k, a in [(D(2026, 9, 11), 'groceries', 1980), (D(2026, 9, 12), 'cafe', 330), (D(2026, 9, 13), 'taxi', 520), (D(2026, 9, 14), 'pharmacy', 1210.4),
                    (D(2026, 9, 15), 'cinema', 850), (D(2026, 9, 16), 'groceries', 2420.75)]:
        o.buy(d, k, a, desc_fmt='Покупка. {m}')
    ops = o.sorted()
    opening = 2500.0
    bal = balances(ops, opening)
    header = [('Другой банк', 'b', 11), ('Выписка по счёту', 'b', 12), 'Номер счёта: 40817810300005550123', 'Период: 10.09.2026 — 16.09.2026',
              'Владелец счёта: Лебедев Аркадий Борисович', f'Остаток на начало периода: {money(opening)}{NB}₽']
    cols = [('Дата', 40, 100, 'left'), ('Описание операции', 104, 395, 'left'), ('Сумма', 400, 470, 'right'), ('Остаток', 475, 555, 'right')]
    # шифрование каждый раз даёт другой файл: пересобираем только по --with-encrypted (или если файла ещё нет)
    if WITH_ENCRYPTED or not (reuse('encrypted-2468.pdf') or (OUT / 'encrypted-2468.pdf').exists()):
        table_pdf(OUT / 'encrypted-2468.pdf', header, cols, ops, lambda op, b: [ddmmyyyy(op['date']), op['desc'], money(op['amount'], 'minus', cur='₽'), money(b, cur='₽')],
                  opening=opening, encrypt='2468')
    pii = [dict(type='fio', value='Лебедев Аркадий Борисович', tokens=['лебедев', 'борисович']), dict(type='account', value='40817810300005550123')]
    t_ok = base_truth('encrypted-2468.pdf', 'PDF под паролем 2468 — с верным паролем', ops, dict(account=1, fio=1),
                      statement=dict(periodFrom='2026-09-10', periodTo='2026-09-16', accountMask='••0123', openingBalance=opening), totals=dict(balanceChain=True),
                      pii=pii, keep=['ООО «Вектор Плюс»'], recurring=[])
    t_ok['password'] = '2468'
    t_no = dict(file='encrypted-2468.pdf', title='PDF под паролем — без пароля', expect=dict(ok=False, error='encrypted'), pii=pii)
    t_bad = dict(file='encrypted-2468.pdf', title='PDF под паролем — неверный пароль', expect=dict(ok=False, error='encrypted'), password='1357', pii=pii)
    return t_ok, t_no, t_bad


# ---------------------------------------------------------------------
# Негативные примеры
# ---------------------------------------------------------------------

def negatives():
    out = []
    # скан: страница выписки как картинка, текстового слоя нет
    src = Pdf()
    src.new_page()
    header_lines(src, [('Другой банк', 'b', 11), ('Выписка по счёту', 'b', 12), 'Клиент: Яковлева Нина Павловна', 'Период: 01.09.2026 — 30.09.2026',
                       '01.09.2026   Продукты «Северный двор»        −1 200,00', '02.09.2026   Кофейня «Ветка»                  −350,00'])
    pix = src.page.get_pixmap(dpi=60, colorspace=pymupdf.csGRAY)
    scan = pymupdf.open()
    pg = scan.new_page(width=Pdf.W, height=Pdf.H)
    pg.insert_image(pg.rect, pixmap=pix)
    save_fixed(scan, OUT / 'negative-scan.pdf')
    scan.close()
    src.doc.close()
    out.append(dict(file='negative-scan.pdf', title='Скан: в PDF только изображение страницы', expect=dict(ok=False, error='no_text_layer'),
                    pii=[dict(type='fio', value='Яковлева Нина Павловна', tokens=['яковлев', 'павловн'])]))
    # не выписка: договор аренды
    p = Pdf()
    p.new_page()
    text = ['ДОГОВОР АРЕНДЫ КВАРТИРЫ № 12', 'г. Москва, 1 сентября 2026 г.', '',
            'Наймодатель Яковлева Нина Павловна, паспорт 45 10 123456, и наниматель Марков Иван Сергеевич,',
            'паспорт 45 11 654321, заключили настоящий договор о нижеследующем.', '1. Наймодатель передаёт нанимателю квартиру по адресу:',
            'г. Москва, ул. Примерная, д. 9, кв. 4, а наниматель вносит плату 38 000 рублей в месяц.', '2. Плата вносится не позднее 3-го числа каждого месяца.',
            '3. Договор заключён на 11 месяцев.']
    header_lines(p, text)
    p.save(OUT / 'negative-not-statement.pdf')
    out.append(dict(file='negative-not-statement.pdf', title='Не выписка: договор аренды с паспортными данными', expect=dict(ok=False, error='not_supported'),
                    pii=[dict(type='fio', value='Яковлева Нина Павловна'), dict(type='passport', value='45 10 123456'), dict(type='person_name', value='Марков Иван Сергеевич')]))
    # справка без таблицы операций
    p = Pdf()
    p.new_page()
    header_lines(p, [('Другой банк', 'b', 11), ('Справка об остатке денежных средств на счёте', 'b', 12), 'Клиент: Яковлева Нина Павловна',
                     'Счёт № 40817810000000007777', 'По состоянию на 10.10.2026 остаток на счёте составляет 15 420,00 ₽.',
                     'Справка выдана для предъявления по месту требования. Выписка операций за период не прилагается.'])
    p.save(OUT / 'negative-no-table.pdf')
    out.append(dict(file='negative-no-table.pdf', title='Справка об остатке: слова выписки есть, таблицы операций нет', expect=dict(ok=False, error='no_table'),
                    pii=[dict(type='fio', value='Яковлева Нина Павловна'), dict(type='account', value='40817810000000007777')]))
    # пустой период
    p = Pdf()
    p.new_page()
    y = header_lines(p, [('Другой банк', 'b', 11), ('Выписка по счёту', 'b', 12), 'Клиент: Яковлева Нина Павловна', 'Период: 01.10.2026 — 10.10.2026',
                         'Остаток на начало периода: 0,00 ₽'])
    y += 8
    for t, x, al in (('Дата', 40, 'left'), ('Описание операции', 110, 'left'), ('Сумма', 470, 'right'), ('Остаток', 555, 'right')):
        p.text(x, y, t, size=8, font='b', align=al)
    p.text(40, y + 22, 'За указанный период операций не было', size=8.5)
    p.save(OUT / 'negative-empty-period.pdf')
    out.append(dict(file='negative-empty-period.pdf', title='Выписка за период без операций', expect=dict(ok=False, error='empty'),
                    pii=[dict(type='fio', value='Яковлева Нина Павловна')]))
    # повреждённый файл: начало PDF и мусор
    good = (OUT / 'layout-lines.pdf').read_bytes()
    rnd = random.Random(5)
    (OUT / 'negative-damaged.pdf').write_bytes(good[:400] + bytes(rnd.randrange(256) for _ in range(1600)))
    out.append(dict(file='negative-damaged.pdf', title='Повреждённый PDF: файл обрезан', expect=dict(ok=False, error='not_supported'),
                    pii=[dict(type='fio', value=KIM['fio'])]))
    # CSV, но не выписка
    csv = '\ufeffНаименование;Артикул;Цена;Количество\r\nЧайник электрический;A-1021;2490,00;1\r\nКружка;B-77;350,00;4\r\nСкатерть;C-5;1290,00;1\r\n'
    (OUT / 'negative-not-statement.csv').write_text(csv, encoding='utf-8', newline='')
    out.append(dict(file='negative-not-statement.csv', title='CSV, но не выписка: список товаров', expect=dict(ok=False, error='not_supported'), pii=[]))
    return out


# ---------------------------------------------------------------------
# Эталоны
# ---------------------------------------------------------------------

def base_truth(file, title, ops, header_counts, statement, totals, pii, keep, recurring, redaction_extra=None):
    inc, exp = totals_of(ops)
    t = dict(totals or {})
    t.update(income=inc, expense=exp)
    if t.get('totalsMatch', 'x') is None:
        t.pop('totalsMatch')
    red = pii_counts(ops, header_counts)
    for k, v in (redaction_extra or {}).items():
        if v == 0:
            red.pop(k, None)
    return dict(file=file, title=title, today=TODAY, expect=dict(ok=True), statement=statement, totals=t,
                operations=[{k: v for k, v in x.items() if v is not None} for x in truth_ops(ops)],
                recurring=recurring, redaction=red, pii=pii, keep=keep)


def write_truth(t):
    name = t.pop('_name', None) or t['file'].replace('.pdf', '').replace('.csv', '-csv')
    (OUT / f'{name}.truth.json').write_text(json.dumps(t, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')


MANIFEST_NOTE = ('Тестовый пример для проверки разбора. Данные вымышленные: ФИО, документы и номера придуманы '
                 'для проверки удаления персональных данных.')
# у примера, где вымышленное ФИО записано и в метаданных PDF (автор документа), — отдельная пометка
MANIFEST_EXTRA = {'layout-signed-pages.pdf': ' Вымышленное ФИО — и в метаданных PDF (автор документа): разбор их не читает.'}


def manifest_entry(t):
    return dict(file=t['file'], title=t.get('title', t['file']), description=MANIFEST_NOTE + MANIFEST_EXTRA.get(t['file'], ''), inApp=False)


def reuse(name):
    """Сборка в другую папку без Chrome или без пересборки PDF под паролем: берём готовый файл из app/samples/statements."""
    src, dst = SAMPLES / name, OUT / name
    if OUT.resolve() == SAMPLES.resolve() or not src.exists() or dst.exists():
        return False
    dst.write_bytes(src.read_bytes())
    return True


def build_only(names):
    """Пересобрать только названные макеты (например, --only layout7): остальные файлы и записи манифеста не меняются."""
    builders = {'layout1': layout1, 'layout2': layout2, 'layout3': layout3, 'layout4': layout4, 'layout5': layout5,
                'layout6': layout6, 'layout7': layout7, 'csv_cp1251': csv_cp1251, 'layout_chrome': layout_chrome,
                'layout_ten_pages': layout_ten_pages, 'csv_semicolon': csv_semicolon, 'csv_comma': csv_comma, 'csv_currency': csv_currency,
                'negative_blank': negative_blank}
    unknown = [n for n in names if n not in builders]
    if unknown:
        raise SystemExit(f'неизвестные макеты: {", ".join(unknown)}; есть: {", ".join(builders)}')
    path = OUT / 'manifest.json'
    manifest = json.loads(path.read_text(encoding='utf-8')) if path.exists() else []
    for n in names:
        t = builders[n]()
        write_truth(t)
        entry = manifest_entry(t)
        idx = next((i for i, m in enumerate(manifest) if m['file'] == entry['file']), None)
        if idx is not None:
            manifest[idx] = entry
        else:
            # новая запись — после последней того же вида (layout-, export-, negative-)
            kind = entry['file'].split('-')[0] + '-'
            last_same = max([i for i, m in enumerate(manifest) if m['file'].startswith(kind)], default=len(manifest) - 1)
            manifest.insert(last_same + 1, entry)
        print(f'{entry["file"]:40} {(OUT / entry["file"]).stat().st_size:>8}')
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')


def build_all(use_chrome):
    """Весь набор в папку OUT: файлы, эталоны и манифест."""
    OUT.mkdir(parents=True, exist_ok=True)
    truths = []
    s_ops = story_ops('pdf')
    if use_chrome:
        print_html(story_html(s_ops), OUT / 'story-other-bank.pdf')
    else:
        reuse('story-other-bank.pdf')
    inc, exp = totals_of(s_ops)
    bal = balances(s_ops, STORY_OPENING)
    assert min(bal) > 0, f'остаток уходит в минус: {min(bal)}'
    story = base_truth('story-other-bank.pdf', 'Выписка другого банка за 01.07–10.10.2026: подработка, кредитная карта, подписки, переводы',
                       s_ops, STORY_HEADER_COUNTS, statement=dict(periodFrom='2026-07-01', periodTo='2026-10-10', accountMask='••4417',
                                                                  openingBalance=STORY_OPENING, closingBalance=bal[-1], balanceSource='printed'),
                       totals=dict(totalsMatch=True, balanceChain=True), pii=person_pii(ZORINA) + STORY_PII_EXTRA, keep=STORY_KEEP, recurring=STORY_RECURRING)
    truths.append(story)
    c_ops = story_ops('csv')
    (OUT / 'story-other-bank.csv').write_text(story_csv(c_ops), encoding='utf-8', newline='')
    truths.append(base_truth('story-other-bank.csv', 'Та же выписка в CSV: точка с запятой, MCC, маска карты, отклонённая операция',
                             c_ops, {}, statement=dict(periodFrom=c_ops[0]['date'].isoformat(), periodTo=c_ops[-1]['date'].isoformat()), totals={},
                             pii=[p for p in STORY_PII_EXTRA], keep=STORY_KEEP, recurring=STORY_RECURRING))
    truths += [layout1(), layout2(), layout3(), layout4(), layout5(), layout6(), layout7(), layout_chrome(render=use_chrome), layout_ten_pages(),
               csv_cp1251(), csv_semicolon(), csv_comma(), csv_currency()]
    ok, no, bad = encrypted()
    truths.append(ok)
    no['_name'] = 'encrypted-no-password'
    bad['_name'] = 'encrypted-wrong-password'
    truths += [no, bad]
    for n in negatives():
        truths.append(n)
    truths.append(negative_blank())
    for t in truths:
        write_truth(t)
    manifest = [
        dict(file='story-other-bank.pdf', title='Выписка другого банка, PDF', description='Июль — октябрь 2026: подработка около 20-го, платёж по кредитной карте 15-го, подписки, переводы. Данные вымышленные.', inApp=True),
        dict(file='story-other-bank.csv', title='Та же выписка, CSV', description='Выгрузка операций в CSV из приложения другого банка. Данные вымышленные.', inApp=True),
    ]
    for t in truths:
        if t['file'] not in [m['file'] for m in manifest]:
            manifest.append(manifest_entry(t))
    (OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')


def digests(folder):
    return {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(Path(folder).iterdir()) if f.is_file()}


def parse_args(argv=None):
    ap = argparse.ArgumentParser(
        prog='make_statements.py', add_help=False,
        description='Тестовые выписки для импорта: PDF разных макетов, CSV, негативные примеры, эталоны *.truth.json и manifest.json. '
                    'Без --write и без --out результат пишется во временную папку: примеры в репозитории не меняются.')
    ap.add_argument('-h', '--help', action='help', help='показать эту справку и выйти')
    ap.add_argument('--write', action='store_true',
                    help='записать результат в app/samples/statements (то же, что --out app/samples/statements)')
    ap.add_argument('--out', metavar='ПАПКА', help='папка результата; по умолчанию — новая временная папка')
    ap.add_argument('--only', metavar='МАКЕТЫ', help='только названные макеты через запятую (например, layout7,csv_cp1251); манифест дополняется')
    ap.add_argument('--no-chrome', action='store_true', help='без Chrome: PDF, напечатанные из HTML, берутся готовыми из app/samples/statements')
    ap.add_argument('--with-encrypted', action='store_true', help='пересобрать и PDF под паролем (байты каждый раз новые)')
    ap.add_argument('--check-determinism', action='store_true', help='собрать дважды во временные папки и сравнить SHA-256 всех файлов')
    return ap.parse_args(argv)


def main(argv=None):
    global OUT, WITH_ENCRYPTED
    args = parse_args(argv)
    use_chrome = not args.no_chrome
    WITH_ENCRYPTED = args.with_encrypted
    if args.check_determinism:
        if args.write or args.out or args.only:
            raise SystemExit('--check-determinism собирает весь набор во временные папки: --write, --out и --only с ним не задаются')
        # два запуска в пустые временные папки: все файлы должны совпасть байт в байт (SHA-256)
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            runs = []
            for folder in (a, b):
                OUT = Path(folder)
                build_all(use_chrome)
                runs.append(digests(folder))
            names = sorted(set(runs[0]) | set(runs[1]))
            diff = [n for n in names if runs[0].get(n) != runs[1].get(n)]
            for n in names:
                print(f'{"≠" if n in diff else "="} {n:40} {(runs[0].get(n) or "-")[:16]}')
            print(f'файлов {len(names)}, различаются {len(diff)}' + ('' if use_chrome else ' (без Chrome: PDF из Chrome взяты готовыми)'))
            if diff:
                raise SystemExit(1)
        return
    if args.write and args.out and Path(args.out).resolve() != SAMPLES.resolve():
        raise SystemExit('--write пишет в app/samples/statements; другая папка — только через --out')
    # в репозиторий — только по явному --write или --out app/samples/statements; иначе — временная папка
    OUT = SAMPLES if args.write else Path(args.out).resolve() if args.out else Path(tempfile.mkdtemp(prefix='fc-statements-'))
    OUT.mkdir(parents=True, exist_ok=True)
    print(f'папка результата: {OUT}' + ('' if args.write or args.out else ' (временная; в репозиторий — с --write)'))
    if args.only:
        build_only([n for n in args.only.split(',') if n])
    else:
        build_all(use_chrome)
    for f in sorted(OUT.iterdir()):
        print(f'{f.name:40} {f.stat().st_size:>8}')


if __name__ == '__main__':
    main()
