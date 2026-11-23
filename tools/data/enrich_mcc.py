"""Обогащение операций data/mock-bank-api.json: реалистичные MCC и нейтральные названия мест.

Зачем: в исходных данных 116 операций повседневных трат (category "everyday") и 168 покупок продуктов
(category "groceries") шли от одного условного контрагента «Супермаркет / кафе / транспорт» с MCC 5411.
Для аналитики по категориям (категория определяется по MCC, docs/tech/contracts.md, раздел 4) операции
разнесены по местам с правильными MCC (ISO 18245):
  кафе и фастфуд — 5812, 5814; транспорт — 4111, 4121, 4131; аптеки — 5912;
  маркетплейсы и интернет-магазины — 5399, 5964; одежда — 5651, 5691; развлечения — 7832, 7996.
Покупки продуктов получают названия продуктовых магазинов, MCC 5411 у них не меняется.

Что НЕ меняется: id, даты, суммы, валюта, тип, поле category, число и порядок операций. Поэтому прогноз
остатка, характер дня и регулярные платежи (их поиск не смотрит на категории everyday и groceries)
остаются прежними — это проверяют тесты app/test/model.test.mjs.

Распределение детерминированное: место выбирается по сумме (четыре корзины), по типу дня (рабочий или
выходной/праздник по data/production-calendar-2026.json) и по номеру операции; для отдельных операций место
задано явно (OVERRIDES). Повторный запуск ничего не меняет. Названия мест вымышленные и нейтральные, без брендов.

Запуск из корня репозитория:
  python -X utf8 tools/data/enrich_mcc.py           # переписать data/mock-bank-api.json
  python -X utf8 tools/data/enrich_mcc.py --check   # только проверить, что файл уже обогащён (код 1 — нет)
"""
import argparse
import collections
import datetime
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
API = ROOT / "data" / "mock-bank-api.json"
CAL = ROOT / "data" / "production-calendar-2026.json"
PLACEHOLDER = "Супермаркет / кафе / транспорт"

# Места: ключ → (название контрагента, MCC). Названия вымышленные.
PLACES = {
    # транспорт
    "transit": ("Городской транспорт: пополнение проездного", 4111),
    "suburban": ("Пригородный поезд", 4111),
    "taxi": ("Служба такси «Магистраль»", 4121),
    "bus": ("Междугородний автобус", 4131),
    # кафе и рестораны
    "coffee": ("Кофейня «Утро»", 5814),
    "fastfood": ("Фуд-корт «Перекус»", 5814),
    "canteen": ("Столовая «Домашняя кухня»", 5812),
    "cafe": ("Кафе «Терраса»", 5812),
    "restaurant": ("Ресторан «Три окна»", 5812),
    # здоровье
    "pharmacy": ("Аптека «Ромашка»", 5912),
    "pharmacy2": ("Аптека у дома", 5912),
    # маркетплейсы и интернет-магазины
    "market": ("Маркетплейс «Всё в дом»", 5399),
    "catalog": ("Интернет-магазин «Посылка»", 5964),
    # одежда
    "clothes": ("Магазин одежды «Сезон»", 5651),
    "clothes2": ("Одежда и обувь «Гардероб»", 5691),
    # развлечения
    "cinema": ("Кинотеатр «Премьера»", 7832),
    "park": ("Парк аттракционов «Карусель»", 7996),
}

# Повседневные траты: корзина суммы → варианты мест (в рабочий день и в выходной).
EVERYDAY = {
    "workday": {
        "small": ["transit", "coffee", "fastfood", "pharmacy", "transit", "canteen"],                    # до 700 ₽
        "medium": ["canteen", "taxi", "pharmacy2", "fastfood", "catalog", "cafe", "market", "transit"],  # 701–1 300 ₽
        "large": ["market", "clothes"],                                                                 # 1 301–2 100 ₽
        "xl": ["clothes", "market", "restaurant"],                                                      # от 2 101 ₽
    },
    "dayoff": {
        "small": ["coffee", "suburban", "pharmacy"],
        "medium": ["bus", "cinema"],
        "large": ["restaurant", "cinema", "clothes2", "park", "bus", "catalog", "cafe"],
        "xl": ["restaurant", "clothes", "park", "restaurant", "clothes2"],
    },
}

# Точечные места для отдельных повседневных трат (поверх распределения по корзинам): в «Тратах» за 1–11 октября
# («сегодня» демо — 11 октября) так видно шесть категорий, а не пять — воскресенье 11 октября — кино. Сумма, дата
# и поле category операции не меняются (22.11.2026).
OVERRIDES = {"tx1344": "cinema"}

# Продукты: MCC 5411 остаётся, меняется только название магазина.
GROCERIES = {
    "small": ["Магазин «Продукты 24»", "Супермаркет «Колосок»"],                        # до 900 ₽
    "medium": ["Супермаркет «Колосок»", "Магазин «Продукты 24»", "Супермаркет «Колосок»"],  # 901–2 100 ₽
    "xl": ["Гипермаркет «Большая корзина»", "Супермаркет «Колосок»"],                   # от 2 101 ₽
}


def bucket(amount, kind):
    a = abs(amount)
    if kind == "groceries":
        return "small" if a <= 900 else "medium" if a <= 2100 else "xl"
    return "small" if a <= 700 else "medium" if a <= 1300 else "large" if a <= 2100 else "xl"


def choose(options, tx):
    """Детерминированный выбор: номер операции + число месяца по модулю числа вариантов."""
    n = int("".join(ch for ch in tx["id"] if ch.isdigit()) or 0)
    return options[(n + int(tx["date"][8:10])) % len(options)]


def enrich(api, holidays):
    def day_off(date):
        return datetime.date.fromisoformat(date).weekday() >= 5 or date in holidays

    changed = 0
    for tx in api["transactions"]:
        cat = tx.get("category")
        if cat == "everyday":
            kind = "dayoff" if day_off(tx["date"]) else "workday"
            name, mcc = PLACES[OVERRIDES.get(tx["id"]) or choose(EVERYDAY[kind][bucket(tx["amount"], cat)], tx)]
        elif cat == "groceries":
            name, mcc = choose(GROCERIES[bucket(tx["amount"], cat)], tx), 5411
        else:
            continue
        if tx.get("counterparty") != name or tx.get("mcc") != mcc:
            changed += 1
        tx["counterparty"] = name  # порядок ключей в операции сохраняется: присваивание существующих полей
        tx["mcc"] = mcc
    return changed


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--check", action="store_true", help="не писать файл, только проверить")
    args = ap.parse_args()

    raw = API.read_text(encoding="utf-8")
    api = json.loads(raw)
    cal = json.loads(CAL.read_text(encoding="utf-8"))
    holidays = set(cal["holidays_on_weekdays"])

    before = [(t["id"], t["date"], t["amount"], t["type"], t["category"]) for t in api["transactions"]]
    changed = enrich(api, holidays)
    after = [(t["id"], t["date"], t["amount"], t["type"], t["category"]) for t in api["transactions"]]
    assert before == after, "изменились id, даты, суммы, типы или категории"
    left = sum(1 for t in api["transactions"] if t.get("counterparty") == PLACEHOLDER)
    assert left == 0, f"остались операции с условным контрагентом: {left}"

    spend = [t for t in api["transactions"] if t["category"] in ("everyday", "groceries")]
    by_mcc = collections.Counter((t["category"], t["mcc"]) for t in spend)
    summary = ", ".join(f"{c}/{m}: {n}" for (c, m), n in sorted(by_mcc.items()))
    out = json.dumps(api, ensure_ascii=False, indent=1)  # тот же формат, что у исходного файла

    if args.check:
        ok = out == raw
        print(f"enrich_mcc: {'файл уже обогащён' if ok else 'файл нужно обогатить'}; {summary}")
        sys.exit(0 if ok else 1)
    if out != raw:
        API.write_text(out, encoding="utf-8", newline="")
    print(f"enrich_mcc: изменено операций {changed} из {len(api['transactions'])}; {summary}")


if __name__ == "__main__":
    main()
