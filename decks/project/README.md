# Презентация проекта «Финкалендарь» — MVP v3, ноябрь 2026

12 слайдов 16:9 (HTML), PDF и редактируемый PPTX. Открыть презентацию — `index.html` в браузере: стрелки, пробел, свайп или щелчок; номер слайда — в адресе (`#5`).

## Собрать и экспортировать

Из корня репозитория:

```
python -X utf8 decks/project/build.py
python -X utf8 decks/_export/build_pptx.py --only project --pdf
python -X utf8 decks/_export/build_pptx.py --only project --check
python -X utf8 decks/_export/light_pdf.py --only project
```

1. `build.py` подставляет числа финансовой модели (`docs/analytics/finmodel-data.json`) и документов проекта в шаблон `src.html` и пишет `index.html`. Править текст слайдов — в `src.html`, затем пересобрать; `build.py --check` показывает, совпадает ли `index.html` со сборкой.
2. Экспорт пишет `deck.pdf` (по слайду на страницу 1920×1080) и `deck.pptx` с заметками докладчика из `notes.md`.
3. `--check` проверяет число слайдов, заметки, метаданные и отсутствие локальных путей в PDF.
4. `light_pdf.py` пишет облегчённую копию `deck-light.pdf` (около 10&nbsp;МБ вместо 17): фоновые подложки уменьшены вдвое, скриншоты MVP — в JPEG; текст и страницы те же. Её загружать, если форма ограничивает размер файла; основной файл — `deck.pdf`.

Нужны Python 3.13, playwright с установленным Chrome, python-pptx и PyMuPDF. Скриншоты MVP в `img/` — экраны приложения на демо-данных (суммы условные, демо-дата 11&nbsp;октября 2026).
