#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Отложенный набор синтетических выписок — проверка разбора на файлах, под которые он не настраивался.

Макет и подписи колонок, формат дат и сумм, порядок строк, состав шапки, магазины, люди и номера
выбираются случайно от seed. Эталоны (*.truth.json) строятся из тех же данных. Набор не хранится
в репозитории: он собирается заново, а метрики в docs/tech/statement-parser.md посчитаны на нём.

Запуск из корня репозитория:
    python -X utf8 tools/fixtures/make_holdout.py --out <папка> [--seed 2026] [--count 24]
    node tools/statement-cli.mjs --eval <папка> --summary

Все люди, документы, номера, организации и суммы вымышленные; банки не названы.
"""
import argparse
import datetime as dt
import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_statements as ms  # noqa: E402  (общие функции генератора основного набора)

D = dt.date
NB = ms.NB
MINUS = ms.MINUS

SURNAMES = [('Ершова', 'Ершов'), ('Котова', 'Котов'), ('Лаптева', 'Лаптев'), ('Миронова', 'Миронов'), ('Носкова', 'Носков'),
            ('Рябова', 'Рябов'), ('Устинова', 'Устинов'), ('Фомина', 'Фомин'), ('Шилова', 'Шилов'), ('Гаврилова', 'Гаврилов')]
FIRST = {'f': ['Алина', 'Дарья', 'Ксения', 'Лидия', 'Полина', 'Софья', 'Таисия', 'Юлия'],
         'm': ['Арсений', 'Богдан', 'Гордей', 'Ефим', 'Матвей', 'Прохор', 'Тимофей', 'Савва']}
PATRONYMIC = {'f': ['Андреевна', 'Борисовна', 'Глебовна', 'Денисовна', 'Ильинична', 'Олеговна', 'Романовна'],
              'm': ['Андреевич', 'Борисович', 'Глебович', 'Денисович', 'Ильич', 'Олегович', 'Романович']}
CITIES = [('Ярославль', '150000'), ('Самара', '443000'), ('Казань', '420000'), ('Пермь', '614000'), ('Омск', '644000')]
STREETS = ['ул. Садовая', 'ул. Полевая', 'пр-т Мира', 'ул. Заречная', 'пер. Тихий']
SHOPS = [  # название, MCC, категория по смыслу
    ('Супермаркет «Луговой»', 5411, 'groceries'), ('Магазин у дома «Соседи»', 5411, 'groceries'), ('Фермерская лавка «Грядка»', 5499, 'groceries'),
    ('Кафе «Синий кит»', 5812, 'cafe'), ('Кофейня «Зерно и пар»', 5814, 'cafe'), ('Столовая «Обед»', 5812, 'cafe'), ('Пиццерия «Тесто»', 5812, 'cafe'),
    ('Такси «Стрела»', 4121, 'transport'), ('Пригородные поезда, билет', 4111, 'transport'),
    ('АЗС «Север»', 5541, 'auto'), ('Автомойка «Блеск»', 7542, 'auto'),
    ('Аптека «Подорожник»', 5912, 'health'), ('Клиника «Добрый доктор»', 8062, 'health'), ('Салон красоты «Лотос»', 7230, 'health'),
    ('Кинотеатр «Ракурс»', 7832, 'entertainment'), ('Гостиница «Волна»', 7011, 'entertainment'),
    ('Одежда «Твид»', 5651, 'clothes'), ('Обувной салон «Каблучок»', 5661, 'clothes'),
    ('Мебель «Комод»', 5712, 'home'), ('Хозтовары «Ведро»', 5251, 'home'), ('Книжный «Абзац»', 5942, 'education'),
    ('Маркетплейс «Корзина»', 5399, 'other'), ('Цветы «Ромашка»', 5992, 'other'),
]
SUBS = [('Онлайн-кинотеатр «Кадр»', 5815, 299), ('Музыкальный сервис «Ритм»', 5815, 199), ('Облачное хранилище «Туча»', 5818, 149)]
EMPLOYERS = ['ООО «Вектор-Плюс»', 'АО «Северный порт»', 'ООО «Лесная школа»', 'ООО «Тёплый дом»']
MONTHS = ms.MONTHS_GEN
TR = dict(zip('абвгдеёжзийклмнопрстуфхцчшщъыьэюя', ['a', 'b', 'v', 'g', 'd', 'e', 'e', 'zh', 'z', 'i', 'y', 'k', 'l', 'm', 'n', 'o', 'p', 'r', 's', 't', 'u',
                                                   'f', 'kh', 'ts', 'ch', 'sh', 'sch', '', 'y', '', 'e', 'yu', 'ya']))


def translit(s):
    return ''.join(TR.get(c, c) for c in s.lower())


def digits(rnd, n):
    return ''.join(rnd.choice('0123456789') for _ in range(n))


def snils(rnd):
    d = digits(rnd, 9)
    s = sum(int(c) * (9 - i) for i, c in enumerate(d))
    k = s if s < 100 else (0 if s in (100, 101) else s % 101 % 100)
    return f'{d[:3]}-{d[3:6]}-{d[6:]} {k:02d}'


def person(rnd):
    g = rnd.choice('fm')
    sur = rnd.choice(SURNAMES)[0 if g == 'f' else 1]
    first, pat = rnd.choice(FIRST[g]), rnd.choice(PATRONYMIC[g])
    city, post = rnd.choice(CITIES)
    return dict(g=g, sur=sur, first=first, pat=pat, fio=f'{sur} {first} {pat}', short=f'{sur} {first[0]}.{pat[0]}.',
                birth=f'{rnd.randint(1, 28):02d}.{rnd.randint(1, 12):02d}.{rnd.randint(1962, 2003)}',
                passport=f'{rnd.randint(10, 99)} {rnd.randint(10, 99)} {digits(rnd, 6)}', city=city, postcode=post,
                street=f'{rnd.choice(STREETS)}, д. {rnd.randint(1, 120)}, кв. {rnd.randint(1, 300)}',
                inn=ms.inn12(str(rnd.randint(10, 99)) + digits(rnd, 8)), snils=snils(rnd),
                phone=f'+7 ({rnd.randint(900, 999)}) {rnd.randint(100, 999)}-{rnd.randint(10, 99)}-{rnd.randint(10, 99)}',
                email=f'{translit(first)}.{translit(sur)}{rnd.randint(1, 99)}@example.org',
                account='40817810' + digits(rnd, 12), card=ms.luhn_fix('2200' + digits(rnd, 11)))


def other_people(rnd, owner, n):
    out = []
    while len(out) < n:
        p = person(rnd)
        if p['sur'][:4] != owner['sur'][:4] and p['first'] != owner['first']:
            out.append(p)
    return out


class Spec:
    """Случайные параметры одного файла: макет, подписи, форматы."""

    def __init__(self, rnd, i):
        self.kind = rnd.choice(['signed', 'signed', 'inout', 'twodates', 'debitcredit', 'category', 'csv-signed', 'csv-inout'])
        self.date_fmt = rnd.choice(['dmy', 'dmy-time', 'dmy2', 'text']) if not self.kind.startswith('csv') else rnd.choice(['dmy', 'dmy-time', 'iso'])
        self.money_sep = rnd.choice([NB, ' ', ''])
        self.money_dot = rnd.random() < 0.25
        self.minus = rnd.choice([MINUS, '-'])
        self.cur = rnd.random() < 0.3
        self.plus = rnd.random() < 0.5
        self.newest_first = rnd.random() < 0.3
        self.balance = self.kind in ('signed', 'inout', 'csv-inout') and rnd.random() < 0.7
        self.totals = rnd.random() < 0.6
        self.desc_fmt = rnd.choice(['{n}', 'Оплата. {n}', 'Покупка. {n}, г. {c}', 'Оплата товаров и услуг. {n}. MCC {m}', 'Карта *{k}. {n}'])
        self.footer_name = rnd.random() < 0.3
        self.months = rnd.choice([3, 4])
        self.semimonthly = rnd.random() < 0.5
        self.header = {k: rnd.random() < 0.65 for k in ('birth', 'passport', 'address', 'inn', 'snils', 'phone', 'email', 'card')}
        self.owner_label = rnd.choice(['Клиент', 'ФИО', 'Владелец счёта', 'Держатель карты'])
        self.full_account = rnd.random() < 0.6
        self.delim = rnd.choice([';', ','])
        self.cp1251 = rnd.random() < 0.4
        self.name = f'holdout-{i:02d}-{self.kind}'


def fmt_date(d, f, rnd):
    if f == 'dmy':
        return d.strftime('%d.%m.%Y')
    if f == 'dmy-time':
        return d.strftime('%d.%m.%Y') + f' {rnd.randint(8, 22):02d}:{rnd.randint(0, 59):02d}'
    if f == 'dmy2':
        return d.strftime('%d.%m.%y')
    if f == 'iso':
        return d.isoformat()
    return f'{d.day} {MONTHS[d.month - 1]} {d.year}'


def fmt_money(v, sp, signed):
    kop = round(abs(v) * 100)
    r, k = divmod(kop, 100)
    s = f'{r:,}'.replace(',', sp.money_sep) + ('.' if sp.money_dot else ',') + f'{k:02d}'
    if signed and v < 0:
        s = sp.minus + s
    if signed and v > 0 and sp.plus:
        s = '+' + s
    return s + (f'{NB}₽' if sp.cur else '')


def build_ops(rnd, sp, owner, start, end):
    o = ms.Ops(rnd.randint(1, 10 ** 6))
    people = other_people(rnd, owner, 4)
    emp = rnd.choice(EMPLOYERS)
    shops = rnd.sample(SHOPS, 12)
    subs = rnd.sample(SUBS, rnd.randint(1, 2))
    recurring = []
    pii = {}

    def add(date, desc, amount, type_, cat, cp=None, mcc=None, kinds=()):
        if start <= date <= end:
            o.add(date, desc, amount, type_, cat, cp, mcc=mcc)
            for k in kinds:
                pii[k] = pii.get(k, 0) + 1

    months = []
    m = D(start.year, start.month, 1)
    while m <= end:
        months.append(m)
        m = D(m.year + (m.month // 12), m.month % 12 + 1, 1)
    salary = round(rnd.uniform(45000, 90000), -2)
    advance = round(salary * 0.4, -2)
    loan = round(rnd.uniform(4000, 15000), 0)
    loan_no = digits(rnd, 12)
    ls_no = digits(rnd, 10)
    loan_day, sub_days = rnd.randint(3, 27), [rnd.randint(1, 27) for _ in subs]
    for mo in months:
        add(D(mo.year, mo.month, 10), rnd.choice(['Зарплата. {e}', 'Зачисление заработной платы, {e}', 'Заработная плата за месяц. {e}']).format(e=emp),
            salary + rnd.choice([0, 0, 1250.5]), 'income', 'income', emp)
        if sp.semimonthly:
            add(D(mo.year, mo.month, 25), f'Аванс. {emp}', advance, 'income', 'income', emp)
        add(D(mo.year, mo.month, loan_day), f'Погашение кредита по договору № {loan_no}', -loan, 'payment', 'finance', None, kinds=('account',))
        add(D(mo.year, mo.month, 18), f'Оплата ЖКУ, лицевой счёт {ls_no}', -round(rnd.uniform(5000, 6200), 2), 'payment', 'utilities', None, kinds=('account',))
        for (name, mcc, price), day in zip(subs, sub_days):
            add(D(mo.year, mo.month, day), sp.desc_fmt.format(n=name, c=owner['city'], m=mcc, k=owner['card'][-4:]), -price, 'card', 'subscriptions', name, mcc=mcc,
                kinds=('card',) if '{k}' in sp.desc_fmt else ())
    # регулярные — по правилу модуля (docs/ux/mvp-v3-spec.md, Д-14): не меньше 3 повторов, 2 — в выписке короче 75 дней
    need = 2 if (end - start).days < 75 else 3
    count = lambda desc_part, amount=None: sum(1 for x in o.items if desc_part in x['desc'] and (amount is None or x['amount'] == amount))  # noqa: E731
    if count(emp) - count('Аванс') >= need:
        recurring.append(dict(kind='salary', direction='in', dayOfMonth=10, titleIncludes=emp))
    if sp.semimonthly and count('Аванс') >= need:
        recurring.append(dict(kind='salary', direction='in', dayOfMonth=25, amount=advance))
    if count(loan_no) >= need:
        recurring.append(dict(kind='loan', direction='out', dayOfMonth=loan_day, amount=-loan))
    if count('Оплата ЖКУ') >= need:
        recurring.append(dict(kind='bill', direction='out', dayOfMonth=18))
    for (name, mcc, price), day in zip(subs, sub_days):
        if count(name, -price) >= need:
            recurring.append(dict(kind='subscription', direction='out', dayOfMonth=day, amount=-price, titleIncludes=name))
    # покупки: случайные дни, разные магазины
    span = (end - start).days
    for _ in range(rnd.randint(25, 45)):
        name, mcc, cat = rnd.choice(shops)
        d = start + dt.timedelta(days=rnd.randint(0, span))
        add(d, sp.desc_fmt.format(n=name, c=owner['city'], m=mcc, k=owner['card'][-4:]), -round(rnd.uniform(90, 4800), 2), 'card', cat, name, mcc=mcc,
            kinds=('card',) if '{k}' in sp.desc_fmt else ())
    # переводы людям и от людей, свои счета, наличные, комиссия, кешбэк, возврат
    p1, p2, p3, p4 = people
    day = lambda: start + dt.timedelta(days=rnd.randint(0, span))  # noqa: E731
    add(day(), f'Перевод от {p1["sur"]} {p1["first"]} {p1["pat"]}', round(rnd.uniform(500, 9000), -1), 'transfer', 'income', None, kinds=('person_name',))
    add(day(), f'Перевод по СБП от {p2["first"]} {p2["sur"][0]}.', round(rnd.uniform(300, 5000), -1), 'transfer', 'income', None, kinds=('person_name',))
    add(day(), f'Перевод для {p3["sur"]} {p3["first"][0]}.{p3["pat"][0]}.', -round(rnd.uniform(500, 7000), -1), 'transfer', 'transfers', None, kinds=('person_name',))
    phone4 = f'+7 9{rnd.randint(10, 99)} {rnd.randint(100, 999)}-{rnd.randint(10, 99)}-{rnd.randint(10, 99)}'
    add(day(), f'Перевод по номеру телефона {phone4}, получатель {p4["first"]} {p4["sur"][0]}.', -round(rnd.uniform(300, 4000), -1), 'transfer', 'transfers', None,
        kinds=('phone', 'person_name'))
    add(day(), 'Перевод между своими счетами', -round(rnd.uniform(3000, 20000), -2), 'transfer', 'transfers', None)
    add(day(), 'Снятие наличных в банкомате', -round(rnd.uniform(1000, 10000), -2), 'cash', 'cash', None)
    add(day(), 'Комиссия за обслуживание карты', -rnd.choice([49, 79, 99, 150]), 'fee', 'finance', None)
    add(day(), 'Начисление кешбэка за покупки', round(rnd.uniform(30, 900), 2), 'income', 'income', None)
    name, mcc, cat = rnd.choice([s for s in shops if s[2] in ('clothes', 'home', 'other', 'health')] or shops)
    add(day(), f'Возврат покупки. {name}', round(rnd.uniform(300, 3000), 2), 'refund', cat, name, mcc=mcc)
    p_pii = [dict(type='person_name', value=f'{p["sur"]} {p["first"]}', tokens=[p['sur']]) for p in (p1, p3)]
    p_pii += [dict(type='person_name', value=f'{p2["first"]} {p2["sur"][0]}.', tokens=[]), dict(type='phone', value=phone4)]
    p_pii += [dict(type='account', value=loan_no), dict(type='account', value=ls_no)]
    p_pii += extra_ops(add, owner, start, end)
    p_pii += extra_ops_r2(add, owner, start, end)
    return o.sorted(), recurring, pii, p_pii, [s[0] for s in shops]


# Сообщение отправителя в переводе и категория, которую оно подсказывает (остальные сообщения — «Переводы»)
MESSAGES = [('подарок', 'transfers'), ('долг', 'transfers'), ('за билеты', 'transfers'), ('аренда', 'utilities'), ('за обучение', 'education'),
            ('С днём рождения', 'transfers')]
SHORT_STREETS = ['Садовая ул.', 'Полевая ул.', 'пр-т Мира', 'Заречная ул.', 'Тихий пер.']


def dat_first(first, g):
    """Имя в дательном падеже: Алина → Алине, Дарья → Дарье, Лидия → Лидии; Арсений → Арсению, Богдан → Богдану, Савва → Савве."""
    if g == 'f':
        return first[:-1] + ('и' if first.endswith('ия') else 'е')
    if first.endswith(('ий', 'ей')):
        return first[:-1] + 'ю'
    if first.endswith('а'):
        return first[:-1] + 'е'
    return first + 'у'


def dat_sur(sur, g):
    """Фамилия в дательном падеже: Котова → Котовой, Фомин → Фомину."""
    return sur[:-1] + 'ой' if g == 'f' else sur + 'у'


def extra_ops(add, owner, start, end):
    """Операции, которых не было в первых прогонах отложенного набора (добавлены 25.11.2026): сообщение отправителя
    в кавычках и после «сообщение:», оплата человеку без отчества, оплата ИП по QR-коду, короткий адрес в квартплате.
    Свой генератор случайных чисел: остальные операции этого файла не меняются. Строки таблицы (время, дата списания)
    оформляются из общей последовательности, поэтому следующие файлы набора с тем же seed — уже другие."""
    rnd = random.Random(f'{owner["fio"]}|{start.isoformat()}|{end.isoformat()}|extra')
    span = (end - start).days
    day = lambda: start + dt.timedelta(days=rnd.randint(0, span))  # noqa: E731
    people = []
    while len(people) < 5:
        p = person(rnd)
        if p['sur'][:4] != owner['sur'][:4] and p['first'] != owner['first'] and all(p['sur'][:4] != q['sur'][:4] for q in people):
            people.append(p)
    q1, q2, q3, q4, ip = people
    (m1, c1), (m2, _), (m3, c3) = rnd.sample(MESSAGES, 3)
    add(day(), f'Перевод по номеру телефона {q1["sur"]} {q1["first"]} «{m1}»', -round(rnd.uniform(300, 6000), -1), 'transfer', c1, None, kinds=('person_name',))
    add(day(), f'Входящий перевод {q2["sur"]} {q2["first"]} «{m2}»', round(rnd.uniform(300, 6000), -1), 'transfer', 'income', None, kinds=('person_name',))
    add(day(), f'Перевод {dat_first(q3["first"], q3["g"])} {dat_sur(q3["sur"], q3["g"])}, сообщение: {m3}', -round(rnd.uniform(300, 6000), -1), 'transfer', c3, None,
        kinds=('person_name',))
    if rnd.random() < 0.5:
        add(day(), f'Оплата репетитору {dat_first(q4["first"], q4["g"])} {dat_sur(q4["sur"], q4["g"])}', -round(rnd.uniform(800, 3000), -2), 'card', 'education',
            'репетитор', kinds=('person_name',))
    else:
        add(day(), f'Оплата {q4["sur"]} {q4["first"]} репетитор', -round(rnd.uniform(800, 3000), -2), 'card', 'education', 'репетитор', kinds=('person_name',))
    add(day(), f'Оплата по QR СБП ИП {ip["sur"]} {ip["first"]} {ip["pat"]}', -round(rnd.uniform(150, 2500), 2), 'card', 'other', 'ИП', kinds=('person_name',))
    street = f'{rnd.choice(SHORT_STREETS)}, {rnd.randint(1, 120)}-{rnd.randint(1, 300)}'
    add(day(), f'Квартплата {street}', -round(rnd.uniform(3000, 6500), 2), 'payment', 'utilities', 'Квартплата', kinds=('address',))
    out = [dict(type='person_name', value=f'{p["sur"]} {p["first"]}', tokens=[p['sur'][:-1] if p['g'] == 'f' else p['sur']]) for p in (q1, q2, q3, q4)]
    out += [dict(type='person_name', value=f'{ip["sur"]} {ip["first"]} {ip["pat"]}'), dict(type='address', value=street)]
    return out


# Операции, добавленные 28.11.2026 (extra_ops_r2): редкие имена без словаря, короткие фамилии, слова о роли, адрес полными словами
RARE_FIRST = {'f': ['Марта', 'Аглая', 'Эльмира', 'Зарина'], 'm': ['Чингиз', 'Джамшуд', 'Ринат', 'Тимур']}
SHORT_SUR = ['Ким', 'Цой', 'Пак', 'Ли', 'Кац']
ROLES = [('Репетитор', 'education'), ('Няня', 'other'), ('Тренер:', 'other')]
ROLE_LABEL = {'Репетитор': 'Репетитор', 'Няня': 'Няня', 'Тренер:': 'Тренер'}
STREET_WORDS = ['Садовая', 'Полевая', 'Заречная', 'Лесная', 'Тихая']
PASSAGE_WORDS = ['Тихий', 'Лесной', 'Садовый', 'Озёрный']
DISTRICT_WORDS = ['Солнечный', 'Северный', 'Южный']
EMPLOYER_NAMES = ['Северный ветер', 'Тёплый дом', 'Лесная школа', 'Вектор-Плюс']
MONTHS_NOM = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']


def extra_ops_r2(add, owner, start, end):
    """Операции, добавленные 28.11.2026: имя предпринимателя и ФИО латиницей («IP SMIRNOVA A.S. KAZAN RUS», «SBP Perevod …»),
    слово о роли и имя без словаря или с короткой фамилией («Няня Марта Ким»), пара в дательном падеже без словаря
    («Оплата занятий Чингизу Котову»), пара в кавычках, адрес клиента полными словами и редкие типы улиц, зарплата переводом,
    сообщение в кавычках перед именем. Свой генератор случайных чисел: остальные операции этого файла не меняются,
    но следующие файлы набора с тем же seed — другие (как и после extra_ops)."""
    rnd = random.Random(f'{owner["fio"]}|{start.isoformat()}|{end.isoformat()}|extra-r2')
    span = (end - start).days
    day = lambda: start + dt.timedelta(days=rnd.randint(0, span))  # noqa: E731
    people = []
    while len(people) < 6:
        p = person(rnd)
        if p['sur'][:4] != owner['sur'][:4] and p['first'] != owner['first'] and all(p['sur'][:4] != q['sur'][:4] for q in people):
            people.append(p)
    ip, lat, sbp, pair, quoted, msg = people
    out = []
    # 1. предприниматель латиницей: «ИП», категория — по описанию (MCC в описании нет)
    sur_l = translit(ip['sur']).upper()
    city_l = translit(owner['city']).upper()
    form = rnd.randrange(4)
    if form == 0:
        desc = f'Оплата товаров и услуг. IP {sur_l} {translit(ip["first"])[0].upper()}.{translit(ip["pat"])[0].upper()}. {city_l} RUS'
    elif form == 1:
        desc = f'Покупка. IP {sur_l} {translit(ip["first"]).upper()} {translit(ip["pat"]).upper()}'
    elif form == 2:
        desc = f'Оплата. I.P. {sur_l}'
    else:
        desc = f'Оплата INDIVIDUALNYY PREDPRINIMATEL {sur_l}'
    add(day(), desc, -round(rnd.uniform(150, 2500), 2), 'card', 'other', 'ИП', kinds=('person_name',))
    out.append(dict(type='person_name', value=f'{sur_l} {translit(ip["first"]).upper()}', tokens=[sur_l]))
    # 2. ФИО с отчеством латиницей в оплате: остаётся слово об услуге
    lat_fio = f'{translit(lat["sur"]).upper()} {translit(lat["first"]).upper()} {translit(lat["pat"]).upper()}'
    add(day(), f'Оплата {lat_fio} маникюр', -round(rnd.uniform(900, 3000), -1), 'card', 'health', 'маникюр', kinds=('person_name',))
    out.append(dict(type='person_name', value=lat_fio, tokens=[translit(lat['sur'])]))
    # 3. перевод латиницей: «Перевод физлицу»
    sbp_name = f'{translit(sbp["sur"]).upper()} {translit(sbp["first"]).upper()}'
    add(day(), f'SBP Perevod {sbp_name}', -round(rnd.uniform(300, 5000), -1), 'transfer', 'transfers', None, kinds=('person_name',))
    out.append(dict(type='person_name', value=sbp_name, tokens=[translit(sbp['sur'])]))
    # 4. слово о роли и имя: редкое имя или короткая фамилия; роль остаётся в подписи. Сумма — от 4000 ₽: оплата
    # репетитору из extra_ops (до 3000 ₽) с той же подписью не складывается с этой в «регулярный платёж» (разброс больше 25 %)
    role, role_cat = rnd.choice(ROLES)
    g = rnd.choice('fm')
    first = rnd.choice(RARE_FIRST[g])
    sur = rnd.choice(SHORT_SUR) if rnd.random() < 0.5 else rnd.choice(SURNAMES)[0 if g == 'f' else 1]
    who = f'{first} {sur}' if rnd.random() < 0.5 else f'{sur} {first}'
    add(day(), f'Оплата. {role} {who}', -round(rnd.uniform(4000, 7000), -2), 'card', role_cat, ROLE_LABEL[role], kinds=('person_name',))
    out.append(dict(type='person_name', value=who, tokens=[w for w in who.split() if len(w) >= 5]))
    # 5. пара в дательном падеже: имя не из словаря, фамилия с окончанием фамилии
    g = pair['g']
    rare = rnd.choice(RARE_FIRST[g])
    dat = f'{dat_first(rare, g)} {dat_sur(pair["sur"], g)}'
    add(day(), f'Оплата занятий {dat}', -round(rnd.uniform(800, 3000), -2), 'card', 'other', 'занятий', kinds=('person_name',))
    out.append(dict(type='person_name', value=f'{pair["sur"]} {rare}', tokens=[pair['sur'][:-1] if g == 'f' else pair['sur']]))
    # 6. пара «Фамилия Имя» занимает кавычки целиком — имя и в кавычках; покупка по QR без названия → «Оплата»
    add(day(), f'Оплата по QR СБП «{quoted["sur"]} {quoted["first"]}»', -round(rnd.uniform(200, 3000), 2), 'card', 'other', 'Оплата', kinds=('person_name',))
    out.append(dict(type='person_name', value=f'{quoted["sur"]} {quoted["first"]}', tokens=[quoted['sur'][:-1] if quoted['g'] == 'f' else quoted['sur']]))
    # 7. адрес клиента полными словами и редкие типы улиц в платеже за жильё
    n, m = rnd.randint(1, 120), rnd.randint(1, 300)
    form = rnd.randrange(4)
    if form == 0:
        addr = f'{rnd.choice(STREET_WORDS)} улица, дом {n}, квартира {m}'
        desc, cp = f'Оплата ЖКУ {addr}', 'ЖКУ'
    elif form == 1:
        addr = f'проезд {rnd.choice(PASSAGE_WORDS)} {n}-{m}'
        desc, cp = f'Домофон {addr}', 'Домофон'
    elif form == 2:
        addr = f'{rnd.choice(STREET_WORDS)} улица, дом {n}, квартира {m}'
        desc, cp = f'Оплата ЖКУ по адресу {addr}', 'ЖКУ'
    else:
        addr = f'мкр. {rnd.choice(DISTRICT_WORDS)}, д. {n}, кв. {m}'
        desc, cp = f'Капремонт {addr}', 'Капремонт'
    add(day(), desc, -round(rnd.uniform(300, 4000), 2), 'payment', 'utilities', cp, kinds=('address',))
    out.append(dict(type='address', value=addr))
    # 8. зарплата переводом от организации без правовой формы: «Зарплата», название в кавычках не хранится (D-6)
    d = day()
    add(d, f'Зачисление перевода «{rnd.choice(EMPLOYER_NAMES)}» зарплата за {MONTHS_NOM[(d.month - 2) % 12]}', round(rnd.uniform(8000, 20000), -2), 'income', 'income',
        'Зарплата')
    # 9. сообщение в кавычках перед именем: сообщения и имени нет в результате
    m1, c1 = rnd.choice(MESSAGES)
    add(day(), f'Перевод «{m1}» {dat_first(msg["first"], msg["g"])} {dat_sur(msg["sur"], msg["g"])}', -round(rnd.uniform(300, 6000), -1), 'transfer', c1, None,
        kinds=('person_name',))
    out.append(dict(type='person_name', value=f'{msg["sur"]} {msg["first"]}', tokens=[msg['sur'][:-1] if msg['g'] == 'f' else msg['sur']]))
    return out


def header_of(sp, owner, start, end, opening):
    acc = owner['account'] if sp.full_account else f'{owner["account"][:5]} *** {owner["account"][-4:]}'
    lines = [('Другой банк', 'b', 11), ('Выписка по счёту', 'b', 12), f'{sp.owner_label}: {owner["fio"]}', f'Номер счёта: {acc}',
             f'Период: с {start.strftime("%d.%m.%Y")} по {end.strftime("%d.%m.%Y")}']
    found = {'fio': 1, 'account': 1 if sp.full_account else 0}
    h = sp.header
    if h['card']:
        lines.append(f'Карта: {ms.group4(owner["card"])}')
        found['card'] = 1
    if h['birth']:
        lines.append(f'Дата рождения: {owner["birth"]}')
        found['birth_date'] = 1
    if h['passport']:
        lines.append(f'Паспорт: {owner["passport"]}')
        found['passport'] = 1
    if h['address']:
        lines.append(f'Адрес регистрации: {owner["postcode"]}, г. {owner["city"]}, {owner["street"]}')
        found['address'] = 1
    if h['inn']:
        lines.append(f'ИНН: {owner["inn"]}')
        found['inn'] = 1
    if h['snils']:
        lines.append(f'СНИЛС: {owner["snils"]}')
        found['snils'] = 1
    if h['phone']:
        lines.append(f'Телефон: {owner["phone"]}')
        found['phone'] = 1
    if h['email']:
        lines.append(f'E-mail: {owner["email"]}')
        found['email'] = 1
    lines.append(f'Остаток на начало периода: {fmt_money(opening, sp, False)}')
    return lines, {k: v for k, v in found.items() if v}


def columns(sp):
    r = random.Random(sp.name)
    dt_t = r.choice(['Дата', 'Дата операции', 'Дата и время'])
    ds_t = r.choice(['Описание', 'Описание операции', 'Назначение платежа', 'Детали операции'])
    am_t = r.choice(['Сумма', 'Сумма операции', 'Сумма в валюте счёта'])
    in_t = r.choice(['Поступление', 'Зачисление', 'Приход'])
    out_t = r.choice(['Списание', 'Расход'])
    bal_t = r.choice(['Остаток', 'Баланс'])
    if sp.kind in ('signed', 'csv-signed'):
        cols = [(dt_t, 'date'), (ds_t, 'desc'), (am_t, 'signed')] + ([(bal_t, 'balance')] if sp.balance else [])
    elif sp.kind in ('inout', 'csv-inout'):
        cols = [(dt_t, 'date'), (ds_t, 'desc'), (in_t, 'in'), (out_t, 'out')] + ([(bal_t, 'balance')] if sp.balance else [])
    elif sp.kind == 'twodates':
        cols = [('Дата операции', 'date'), (r.choice(['Дата списания', 'Дата обработки']), 'post'), (ds_t, 'desc'), (am_t, 'signed')]
    elif sp.kind == 'debitcredit':
        cols = [(dt_t, 'date'), (ds_t, 'desc'), ('Дебет', 'out'), ('Кредит', 'in')]
    else:
        cols = [(dt_t, 'date'), ('Категория', 'cat'), (ds_t, 'desc'), (am_t, 'signed')]
    return cols


BANK_CAT = {'groceries': 'Супермаркеты', 'cafe': 'Рестораны и кафе', 'transport': 'Транспорт', 'auto': 'Автомобиль', 'health': 'Здоровье',
            'entertainment': 'Развлечения', 'clothes': 'Одежда', 'home': 'Дом', 'education': 'Образование', 'other': 'Разное',
            'subscriptions': 'Цифровые сервисы', 'utilities': 'ЖКХ', 'finance': 'Кредиты', 'transfers': 'Переводы', 'cash': 'Наличные', 'income': 'Пополнения'}


def cell_values(sp, cols, op, bal, rnd):
    out = []
    for _, role in cols:
        v = op['amount']
        if role == 'date':
            out.append(fmt_date(op['date'], sp.date_fmt, rnd))
        elif role == 'post':
            out.append(fmt_date(op['date'] + dt.timedelta(days=rnd.choice([0, 1, 1, 2])), 'dmy', rnd))
        elif role == 'desc':
            out.append(op['desc'])
        elif role == 'signed':
            out.append(fmt_money(v, sp, True))
        elif role == 'in':
            out.append(fmt_money(v, sp, False) if v > 0 else '')
        elif role == 'out':
            out.append(fmt_money(v, sp, False) if v < 0 else '')
        elif role == 'balance':
            # отрицательный остаток (овердрафт) — со знаком минус, иначе цепочка остатков в файле не сходится
            out.append(fmt_money(bal, sp, bal < 0))
        elif role == 'cat':
            out.append(BANK_CAT.get(op['category'], 'Разное'))
    return out


def make_one(out_dir, rnd, i):
    sp = Spec(rnd, i)
    owner = person(rnd)
    end = D(2026, 10, rnd.randint(5, 28))
    start = D(end.year, end.month - sp.months + 1, 1)
    opening = round(rnd.uniform(20000, 90000), 2)
    ops, recurring, pii_desc, p_pii, shops = build_ops(rnd, sp, owner, start, end)
    bal = ms.balances(ops, opening)
    inc, exp = ms.totals_of(ops)
    header, found = header_of(sp, owner, start, end, opening)
    cols = columns(sp)
    rows_ops, rows_bal = (list(reversed(ops)), list(reversed(bal))) if sp.newest_first else (ops, bal)
    totals = [f'Итого поступлений: {fmt_money(inc, sp, False)}', f'Итого списаний: {fmt_money(exp, sp, False)}'] if sp.totals else []
    end_lines = [f'Остаток на конец периода: {fmt_money(bal[-1], sp, bal[-1] < 0)}']
    if sp.kind.startswith('csv'):
        file = f'{sp.name}.csv'
        q = lambda s: f'"{s}"' if (sp.delim in s or '"' in s) else s  # noqa: E731
        lines = [q(f'Выписка по счёту {owner["account"][-4:].join(["••", ""])} за период с {start.strftime("%d.%m.%Y")} по {end.strftime("%d.%m.%Y")}'),
                 sp.delim.join(q(t) for t, _ in cols)]
        for op, b in zip(rows_ops, rows_bal):
            lines.append(sp.delim.join(q(v.replace(NB, ' ')) for v in cell_values(sp, cols, op, b, rnd)))
        data = '\r\n'.join(lines) + '\r\n'
        if sp.cp1251:  # в Windows-1251 нет знаков «−» и «₽»: выгрузки в этой кодировке пишут «-» и «руб.»
            data = data.replace(MINUS, '-').replace('₽', 'руб.')
        (out_dir / file).write_bytes(data.encode('cp1251') if sp.cp1251 else ('\ufeff' + data).encode('utf-8'))
        found = {}
        statement = dict(periodFrom=start.isoformat(), periodTo=end.isoformat(), accountMask='••' + owner['account'][-4:])
        tot = dict(balanceChain=True) if sp.balance else {}
    else:
        file = f'{sp.name}.pdf'
        xs = {'date': (40, 118), 'post': (122, 178), 'cat': (122, 210), 'desc': (0, 0), 'signed': (0, 0), 'in': (0, 0), 'out': (0, 0), 'balance': (0, 0)}
        money_cols = [r for _, r in cols if r in ('signed', 'in', 'out', 'balance')]
        right = 555
        spans = {}
        for r in reversed(money_cols):
            spans[r] = (right - 80, right)
            right -= 86
        left = max(xs[r][1] for _, r in cols if r in ('date', 'post', 'cat')) + 6
        spans['desc'] = (left, right)
        pdf_cols = []
        for title, role in cols:
            x0, x1 = spans.get(role, xs[role])
            pdf_cols.append((title, x0, x1, 'right' if role in money_cols else 'left'))
        footer = (lambda n, total: f'{owner["short"]} · страница {n} из {total}') if sp.footer_name else (lambda n, total: f'Страница {n} из {total}')
        cell = lambda op, b: cell_values(sp, cols, op, b, rnd)  # noqa: E731
        # остатки по строкам считает table_pdf от opening; при обратном порядке подаём строки в обратном порядке
        ms.table_pdf(out_dir / file, header, pdf_cols, rows_ops if not sp.newest_first else ops[::-1], cell if not sp.newest_first else
                     (lambda op, b, _m={id(x): y for x, y in zip(ops, bal)}: cell_values(sp, cols, op, _m[id(op)], rnd)),
                     opening=opening, totals=totals, end=end_lines, page_footer=footer)
        if sp.footer_name:
            found['fio'] = found.get('fio', 0) + 1
        statement = dict(periodFrom=start.isoformat(), periodTo=end.isoformat())
        if sp.full_account:
            statement['accountMask'] = '••' + owner['account'][-4:]
        tot = dict(totalsMatch=True) if sp.totals else {}
        if sp.balance:
            tot['balanceChain'] = True
    redaction = dict(found)
    for k in pii_desc:
        redaction[k] = 1
    pii = [dict(type='fio', value=owner['fio']), dict(type='fio', value=owner['short'], tokens=[owner['sur']])]
    for key, t in (('birth', 'birth_date'), ('passport', 'passport'), ('street', 'address'), ('inn', 'inn'), ('snils', 'snils'), ('phone', 'phone'),
                   ('email', 'email'), ('account', 'account'), ('card', 'card')):
        pii.append(dict(type=t, value=owner[key]))
    truth = dict(file=file, title=f'Отложенный набор: {sp.kind}, даты {sp.date_fmt}', today=end.isoformat(), expect=dict(ok=True), statement=statement,
                 totals=dict(tot, income=inc, expense=exp),
                 operations=[{k: v for k, v in x.items() if v is not None} for x in ms.truth_ops(ops)],
                 recurring=recurring, redaction={k: v for k, v in redaction.items() if v}, redactionAtLeast=True, pii=pii + p_pii,
                 keep=sorted(set(op['cp'] for op in ops if op['cp'] and op['cp'] in shops)))
    (out_dir / file.replace('.pdf', '.truth.json').replace('.csv', '-csv.truth.json')).write_text(json.dumps(truth, ensure_ascii=False, indent=1) + '\n',
                                                                                              encoding='utf-8')
    return file


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True)
    ap.add_argument('--seed', type=int, default=2026)
    ap.add_argument('--count', type=int, default=24)
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    rnd = random.Random(a.seed)
    for i in range(1, a.count + 1):
        print(make_one(out, rnd, i))


if __name__ == '__main__':
    main()
