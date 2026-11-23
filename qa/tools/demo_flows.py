"""Сценарии приёмки веб-приложения Финкалендаря — прежнее имя запуска.

Интерфейс MVP v3 (app/index.html) проверяет qa/tools/app_flows.py: главный экран и календарь, лист дня, «Траты» и
правка категорий, импорт всех примеров выписок (включая ошибки и пароль), отчёт «Что мы удалили», «Мои данные» и
удаление, предложения банка, ПК 1440×900, Android-оболочка, работа без сети и установка как приложения.
Сценарии интерфейса MVP v2 (вкладки «Месяц» и «Год», ручной режим) вместе с прежним интерфейсом сняты.

Этот файл оставлен, чтобы прежние команды работали; аргументы и код возврата — как у app_flows.py:
  python -X utf8 qa/tools/demo_flows.py             # все сценарии и скриншоты qa/screenshots/app-*.png
  python -X utf8 qa/tools/demo_flows.py --no-shots  # без скриншотов
  python -X utf8 qa/tools/demo_flows.py --only main,import
"""
import pathlib, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import app_flows  # noqa: E402

if __name__ == "__main__":
    app_flows.main()
