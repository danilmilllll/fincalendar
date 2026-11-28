# Технические договорённости MVP v3

Документ фиксирует структуру репозитория и контракты между модулями: веб-приложение, импорт выписок, категории, Android-оболочка. Изменения контракта — только вместе с тестами и описанием в этом файле.

## 1. Структура репозитория

```
app/                      веб-приложение — один код для браузера, ПК и Android
  index.html              собранный самодостаточный файл (коммитится, открывается двойным щелчком)
  build.mjs               сборка: node app/build.mjs → app/index.html
  copy.md                 все тексты интерфейса (таблицы «Ключ | Текст»)
  manifest.webmanifest    установка на ПК как приложение (PWA)
  sw.js                   офлайн-кэш для режима PWA (работает только по http://localhost)
  icons/                  иконки приложения (SVG/PNG)
  src/
    template.html         разметка-шаблон
    styles.css            стили (токены — docs/03-design-system.md)
    app.js                интерфейс: экраны, листы, события
    model.js              модель: производственный календарь, аванс, прогноз остатка, регулярные платежи, офферы
    scenarios.js          сценарии «что будет, если…»: день выплаты и покупка, варианты с ценой (docs/tech/scenarios.md)
    categories.js         категории трат: MCC → категория, правила по описанию, правки клиента
    bridge.js             связь с Android-оболочкой (на ПК — заглушки)
    statement/            импорт выписок другого банка (PDF, CSV)
      index.js            importStatement() — единая точка входа
      ...                 извлечение текста, разметка таблицы, разбор строк, классификация, маскирование ПДн, сверка
  vendor/
    pdfjs/                pdf.js 3.11.174, legacy-сборка (Apache-2.0) + LICENSE
    fonts/                Manrope (SIL OFL 1.1), woff2 + OFL.txt
  samples/statements/     синтетические выписки (PDF, CSV) и эталоны *.truth.json
  test/                   тесты на node:test (запуск — npm test)
android/                  Android-оболочка (Gradle, Java, без сторонних библиотек)
tools/                    служебные скрипты: генерация тестовых выписок, сборка APK, локальный сервер, разбор выписок
  ci/                     npm test, шаги CI на своём компьютере (npm run ci:local), проверки в Chrome, контракта API
                          и переводов строк в индексе git, выбор Python 3 для служебных скриптов
release/                  готовые APK для установки и их контрольные суммы
decks/                    презентации (HTML → PDF, PPTX)
docs/                     документация: analytics/ — для внешнего читателя, tech/, ux/, security/ — проектная
research/                 доказательная база
qa/                       инструменты проверки и скриншоты
.github/                  CI: workflows/ci.yml — веб-часть, контракт API, переводы строк, отложенные выписки;
                          workflows/android.yml — сборка APK; dependabot.yml — обновление действий GitHub
LICENSE, NOTICE           условия использования проекта и сторонние компоненты с их лицензиями
.gitattributes            переводы строк: текст — LF в любом клоне, примеры выписок и app/index.html — байты как есть
```

## 2. Соглашения о модулях `app/src`

- ES-модули. Разрешены только `export function`, `export const`, `export class` и импорт вида `import { a, b } from './x.js'` (относительный путь). Без `export default`, без динамического `import()`, без побочных эффектов на верхнем уровне, кроме объявления констант.
- Все модули, кроме `app.js` и `bridge.js`, работают без DOM: в браузере, в Android WebView и в Node 18 (тесты, командная строка).
- `build.mjs` склеивает модули в порядке зависимостей, каждый — в своей области видимости, и встраивает в один `<script>`. Данные (`data/*.json`), тексты (`copy.md`), pdf.js, шрифт и тестовые выписки для кнопки «Попробовать на примере» встраиваются в `app/index.html`, поэтому файл работает с диска (`file://`) без сети.
- В собранном файле нет ни одного сетевого адреса, кроме служебного адреса Android-оболочки (раздел 5). Политика CSP в `<meta>` (её собирает `buildCsp` в `build.mjs`): `default-src 'none'`; `script-src` — только хеши встроенных скриптов, без `unsafe-eval` и `unsafe-inline`; `style-src 'unsafe-inline'`; `font-src data:`; `img-src 'self' data: blob:` (`'self'` — только иконки манифеста при установке на ПК); `connect-src 'self' blob: data:` и адрес оболочки; `worker-src 'self' blob:`; `manifest-src 'self'`; `base-uri`, `form-action` и `object-src` — `'none'`. Проверка — `npm run check`.

## 3. Импорт выписки — `app/src/statement/index.js`

```js
importStatement(input, opts) → Promise<ImportResult>   // никогда не бросает исключение: ошибка — ok: false
// input: { bytes: Uint8Array | ArrayBuffer, name?: string, mime?: string }  — PDF или CSV
//        { text: string, name?: string }                                    — CSV/текст
//        name используется только для расширения файла и в результат не попадает
// opts:  { pdfjs?,                // объект pdf.js; по умолчанию globalThis.pdfjsLib (так он подключён в app/index.html),
//                                 // в Node — из app/vendor/pdfjs (tools/statement-cli.mjs, loadPdfjs)
//          today?: 'YYYY-MM-DD',  // «сегодня» календаря: разметка «прошло / будет» и следующая дата регулярных
//          deviceToday?: 'YYYY-MM-DD', // 3.1.0: дата устройства — операции позже неё (с допуском в один день на часовой
//                                 // пояс) не добавляются; без неё граница — более поздняя из today и часов устройства
//          knownOps?: Operation[],// операции банка и ранее добавленных выписок — для поиска дублей
//          password?: string,     // если PDF защищён паролем (вводит клиент); в результат не попадает
//          onProgress?: (stage, info) => void,  // этапы для экрана разбора: 'read', 'table', 'rows' ({ n } — сколько
//                                               // строк разобрано), 'redact', 'check'; ошибка обработчика разбор не прерывает
//          diagnostics?: boolean }// для командной строки и проверок: result.diagnostics без текста файла
```

```js
ImportResult = {
  ok: boolean,
  error?: { code: 'not_supported' | 'encrypted' | 'no_text_layer' | 'no_table' | 'too_large' | 'empty',
            reason,                // уточнение кода: not_supported | damaged | currency | engine | internal |
                                   // encrypted | encrypted_wrong | no_text_layer | no_table | too_large | empty
            message: string },     // фиксированный текст, без фрагментов файла
  statement: { periodFrom, periodTo, accountMask /* '••1234' или null */, currency: 'RUB',
               openingBalance, closingBalance,           // напечатанные в выписке; если их нет — выведенные из колонки
                                                         // остатка, когда цепочка остатков сошлась (3.1.0); иначе null
               balanceSource,                            // 3.1.0: 'printed' — остатки напечатаны в выписке, 'column' — хотя
                                                         // бы один выведен из колонки остатка, null — остатков нет
               layout,                                   // код распознанного макета: 'pdf:table:in-out', 'csv:table:signed'…
               pages },                                  // число страниц PDF; у CSV — null
  operations: Operation[],
  checks: { rowsParsed, rowsSkipped,                       // rowsSkipped — все пропущенные строки
            skippedReasons?: { zero?, future?, currency? },// 3.1.0: сколько из них пропущено и почему — нулевая сумма, дата
                                                           // позже «сегодня», сумма в валюте без суммы в рублях; поля нет,
                                                           // если таких строк нет
            incomeTotal, expenseTotal,
            declaredIncomeTotal?, declaredExpenseTotal?,   // итоги, напечатанные в выписке
            totalsMatch: true | false | null,              // null — итогов в выписке нет
            balanceChain: true | false | null,             // сходится ли цепочка остатков; null — остатков нет
            duplicates },                                  // число совпадений с knownOps
  redaction: { removed: [{ type, count }], total },        // type: fio, person_name, passport, birth_date, address,
                                                           // inn, snils, phone, email, card, account — только виды и число мест
  recurring: RecurringCandidate[],                         // регулярные поступления и платежи для календаря
  diagnostics?: { source, pages, features, chainChecks, chainBreaks, parserVersion }   // только при opts.diagnostics
}

Operation = {                     // совместима с transactions в data/mock-bank-api.json и схемой Operation
  id, date: 'YYYY-MM-DD', amount,  // в docs/tech/openapi.yaml; amount: + поступление, − списание
  currency: 'RUB',
  type: 'income' | 'card' | 'payment' | 'transfer' | 'cash' | 'fee' | 'refund',
  category,                        // id из app/src/categories.js
  mcc: number | null,
  counterparty,                    // без персональных данных физлиц
  source: 'statement',
  confidence,                      // 0..1 — уверенность разбора строки
  ownTransfer?: true,              // перевод между своими счетами: не трата и не поступление
  duplicateOf?: id                 // повтор операции из knownOps: в траты и поиск регулярных не входит
}

RecurringCandidate = {
  id, kind,                        // salary | side_income | income | loan | fee | transfer | subscription | bill | payment
  direction: 'in' | 'out', title, counterparty, category, type,
  amount, amountMin, amountMax,    // медиана и разброс суммы
  period: 'month' | 'week', dayOfMonth, occurrences,
  dates, firstDate, lastDate, nextDate,   // даты повторов — доказательство для клиента; nextDate — после today
  confidence,                      // 0..1; интерфейс включает по умолчанию от 0,65 (условно)
  operationIds
}
```

Версия контракта — `STATEMENT_PARSER_VERSION` в `app/src/statement/index.js` (сейчас `'3.1.0'`, в результате — `diagnostics.parserVersion`). Версия 3.1.0 добавила `opts.deviceToday`, `statement.balanceSource` и `checks.skippedReasons`. Все новые поля необязательные: вызовы версии 3.0 работают без изменений. Изменился смысл `openingBalance` и `closingBalance`: раньше они были `null`, если остатки не напечатаны, теперь выводятся из колонки остатка, когда цепочка остатков сошлась; откуда взят остаток, показывает `balanceSource`.

Как интерфейс (`app/src/app.js`) пользуется контрактом 3.1.0:
- `opts.today` — «сегодня» календаря: у демо-клиента — дата данных (11.10.2026), в режиме «Мои выписки» — дата устройства;
- `opts.deviceToday` — дата устройства; передаётся только в режиме «Мои выписки». У демо-клиента её нет, и граница будущего — более поздняя из даты данных и часов устройства;
- `checks.skippedReasons` — каждая причина отдельной строкой отчёта «Выписка разобрана», в порядке `future`, `currency`, `zero` (ключи `import.report.skipped_future`, `_currency`, `_zero` в `app/copy.md`); строка «не удалось разобрать» (`import.report.skipped`) — только для остальных пропущенных строк: `rowsSkipped` минус строки с причиной. В журнал событий причины не пишутся: в `statement_import_parsed` — только `rows_skipped`;
- `statement.balanceSource` интерфейсом пока не используется.

Гарантии:
- В `ImportResult` нет ФИО клиента и других физлиц, паспортных данных, даты рождения, адреса, ИНН, СНИЛС, телефонов, e-mail, полных номеров карт и счетов (остаются последние 4 цифры). Тест-инвариант: `JSON.stringify(result)` не содержит ни одного значения из поля `pii` эталона `*.truth.json`, в том числе в других падежах и без разделителей.
- Исходные байты, полный текст PDF, метаданные документа, имя файла и пароль не сохраняются и не возвращаются; копия байтов, которую получает pdf.js, после разбора затирается нулями. После разбора остаются только операции и отчёт.
- Направление (поступление/списание) определяется по колонкам «приход/расход», знаку суммы, ключевым словам и цепочке остатков; при расхождении итогов `totalsMatch = false` — интерфейс показывает это клиенту.
- Пределы: 20&nbsp;МБ, 200 страниц, 20&nbsp;000 строк — иначе `too_large` (совпадают с мостом Android, раздел 5).
- Устройство разбора, таблица ошибок и метрики на синтетических выписках — `docs/tech/statement-parser.md`.

## 4. Категории — `app/src/categories.js`

```js
CATEGORIES               // [{ id, name, color, hint }] — 15 категорий трат: продукты, кафе и рестораны, транспорт,
                         // авто и АЗС, здоровье и красота, ЖКУ и связь, подписки, развлечения и отдых, одежда и обувь,
                         // дом и ремонт, образование, кредиты и комиссии, переводы, наличные, прочее
INCOME_CATEGORY          // { id: 'income', … } — «Поступления»; ALL_CATEGORIES — траты и поступления
categoryByMcc(mcc)       // → id; группы и коды MCC по ISO 18245
categoryByText(text)     // → { id, confidence } — по описанию операции (для выписок без MCC)
categorize(op, rules)    // → id; правило клиента → тип операции → MCC → категория банка → описание → «Прочее»
explainCategory(op, rules) // → { id, source, confidence }; source: rule | type | mcc | bank | text | default
spendingByCategory(ops, rules) // траты по категориям: возврат уменьшает траты своей категории; ownTransfer и
                         // duplicateOf не считаются; refundsTotal(ops, rules) — сумма вычтенных возвратов
isOwnTransfer(op)        // перевод между своими счетами (ownTransfer или подпись)
```

## 5. Мост с Android — `app/src/bridge.js` ↔ `android/`

- Страница в оболочке открывается с адреса `https://appassets.androidplatform.net/index.html`; файлы отдаются из `assets/www/` через `shouldInterceptRequest`. Разрешения `INTERNET` у приложения нет.
- Оболочка добавляет объект `window.FinNative`:
  - `platform()` → `'android'`; `version()` → версия приложения;
  - `openBankApps()` — системный выбор приложения (Intent chooser, `MAIN/LAUNCHER`) с заголовком «Откройте приложение банка»; Финкалендарь не читает список установленных приложений.
- Когда клиент делится файлом (`ACTION_SEND`) или открывает его через Финкалендарь (`ACTION_VIEW`), оболочка вызывает `window.FinApp.onSharedFile({ id, name, mime, size })`; веб-часть забирает байты одноразовым запросом `fetch('https://appassets.androidplatform.net/__shared__/' + id)`, после чего оболочка удаляет файл из памяти.
  - `id` — 32 шестнадцатеричных знака (128 случайных бит); файл живёт только в памяти процесса, на диск не пишется, выдаётся один раз; невостребованный удаляется через 10 минут; одновременно — не больше 3 файлов; предел — 20&nbsp;МБ.
  - `name` — только `statement.pdf` или `statement.csv` по типу содержимого: исходное имя файла (в нём часто ФИО) оболочка в страницу не передаёт.
  - Если интерфейс ещё не подписался на файлы, оболочка кладёт метаданные в очередь `window.__finSharedQueue`; при запуске веб-часть разбирает очередь.
- `window.FinApp.onSharedFileError({ code })` — оболочка не смогла принять файл: `too_large`, `not_supported`, `read_failed`, `empty`. Веб-часть показывает понятную ошибку; если обработчика нет, оболочка показывает системное сообщение.
- `window.FinApp.onBack()` — системная кнопка «Назад»: `true`, если страница обработала нажатие сама (закрыла онбординг, лист, шаг импорта или вернулась на предыдущий экран); `false` — только на корневом экране, тогда оболочка идёт назад по истории WebView или закрывается. Подробно — раздел 8.
- Выбор файла — обычный `<input type="file" accept=".pdf,.csv,application/pdf,text/csv">`, оболочка реализует `onShowFileChooser`.
- Вне Android (`window.FinNative` нет) кнопка «Запросить выписку» показывает инструкцию «Как получить выписку», выбор файла и «Попробовать на примере». На экране согласия кнопка — «Согласен, открыть приложение банка» на Android и «Согласен, выбрать файл» на ПК.

## 6. Сборка и проверки

| Команда (из корня) | Что делает |
| --- | --- |
| `npm test` | все тесты `app/test/*.test.mjs`: модель, сценарии, категории, импорт выписок, маскирование, мост, сборка. Каждый файл — отдельный процесс Node, итог одинаков на Node 18–24: «Итого: N тестов в M файлах, ошибок 0». Часть файлов — `npm test -- <файлы>` |
| `npm run build` | `node app/build.mjs` → `app/index.html`; `node app/build.mjs --check` — сверить без записи |
| `npm start` | `node tools/serve.mjs` → http://127.0.0.1:8787, установка как приложение (`--port`, `--no-open`) |
| `npm run check` | офлайн-режим собранного файла: политика CSP и ни одного внешнего адреса |
| `npm run verify` | `npm test`, `npm run build` и `npm run check` подряд — перед коммитом |
| `npm run ci:local` | шаги CI на своём компьютере — те же команды, что в `ci.yml` и `android.yml`, кроме матрицы версий Node, сборки APK в Gradle и клона на Windows: `--quick` — без Chrome, `--log <файл.md>` — журнал прогона с датой, версиями и итогом каждого шага, `--strict` — код 2, если шаг пропущен или дал предупреждение. Итог «пройдено N из N» — только когда выполнены и пройдены все шаги; шаг без инструмента помечается «пропущен», и прогон считается неполным |
| журнал прогона для отчёта | `npm run ci:local -- --strict --log <файл.md>` на машине со всеми инструментами: Python 3, Playwright для Python с Google Chrome (`python -m pip install playwright==1.64.1`) и валидатор контракта — `python -m pip install "openapi-spec-validator==0.9.0" "PyYAML==6.0.4"`, те же версии, что ставит `ci.yml` |
| `python -X utf8 tools/ci/check_contract.py` | контракт API: `docs/tech/openapi.yaml` — валидный OpenAPI 3.0, примеры и `data/mock-bank-api.json` — по схемам (нужен валидатор, строка выше) |
| `node tools/statement-cli.mjs --eval --summary` | разбор синтетических выписок против эталонов и поиск утечек персональных данных (`npm run statement -- --eval --summary`); код 1 — есть расхождение. В CI вывод `--eval` дополнительно проходит строгую сверку `EVAL_GATE` из `ci.yml`: провал — любое расхождение операции с эталоном (не найдена или лишняя, знак, тип, категория, контрагент), а не только итогов. Раз в сутки тот же шлюз проверяет отложенные наборы seed 2026–2039 (544 файла); единственный допуск — известный остаток из `docs/tech/statement-parser.md`, раздел 13: по одному лишнему кандидату в регулярные в seed 2034 и 2037 (`EVAL_ALLOW_RECURRING_EXTRA`) |
| `node tools/ci/eol.mjs` | переводы строк в индексе git — по `.gitattributes`, только чтение (`git ls-files --eol`): список файлов, которые хранятся с CRLF вопреки правилам (i/crlf или i/mixed у файла без `-text` и без `eol=crlf`); код 1, если они есть. Тот же шаг — в `npm run ci:local` и первым в задании `eol` |
| `npm run android` | `node tools/ci/python.mjs tools/android/build_apk.py`: копирует `app/index.html` в оболочку и собирает `release/Finkalendar-<версия>.apk`; `npm run android -- --check-fresh` — APK собран из текущего `app/index.html`. Python 3 — переменная `PYTHON` или первый кандидат, который на `--version` отвечает «Python 3.»: в Windows `py -3`, `python`, `python3`, в Linux и macOS `python3`, `python`; псевдонимы Python из Microsoft Store так отсеиваются |

Переводы строк задаёт `.gitattributes`: текст — LF в любом клоне, `app/index.html` и примеры выписок — байты как есть. Поэтому сборка, APK и контрольные суммы совпадают побайтно на Windows, Linux и macOS; CI проверяет это заданием `eol`. Файл, который попал в индекс с CRLF раньше правила, git при обычном `git add` не перекодирует (при `text=auto` файл с CRLF в индексе остаётся как есть). Такие файлы показывает `node tools/ci/eol.mjs`, исправление — `git add --renormalize .` отдельным коммитом, в котором меняются только переводы строк; файлы с пометкой skip-worktree перед этим снимают с неё — иначе `git add` их пропустит.

Версия MVP — `3.0.0`; `applicationId` — `ru.kaizen.fincalendar`.

## 7. Данные на устройстве: «Мои деньги», траты, планы, первый запуск

Всё, что клиент вводит сам, хранится только в `localStorage` под ключами с префиксом `fc` (список — `STORE_KEYS` в `app/src/model.js`, сценарии — `fc.scenarios`, настройки — `fc.settings`). «Удалить все данные» удаляет все ключи с этим префиксом одним проходом (`store.clear` в `app/src/app.js`), поэтому **новый ключ без префикса `fc` — ошибка**: тест удаления проверяет, что после «Удалить всё» в хранилище нет ни одного ключа `fc*`.

| Данные | Ключ (рекомендуемый) | Поля | Влияет на прогноз | Банку |
| --- | --- | --- | --- | --- |
| Свои записи «Моих денег» | `fc.wallet` | `{ id, kind: 'cash' \| 'other_bank_card' \| 'other_bank_deposit' \| 'other', title, amount, inForecast }` | да, если `inForecast` | только с согласием `statement_offers`: `kind` и `amount`, без `title` |
| Подкатегории и переносы «Запомнить для похожих» | `fc.subcats` | `{ id, category, title }`; правило переноса — в `fc.rules` с полем `sub` | нет | ничего |
| Лимиты | `fc.limits` | `{ id, category, sub?, period: 'week' \| 'month', amount }` | да: ограничивает ожидаемые траты категории | ничего |
| Режим категорий и очередь «Разобрать» | `fc.settings.catMode`, `fc.review` | `catMode: 'auto' \| 'ask'`, `askCategories: [id]`; очередь — `[operationId]` | нет | ничего |
| Метки «Нужно / Хочется» | `fc.tags` | `{ [operationId]: 'need' \| 'want' }` | нет | ничего |
| Планы покупок | `fc.scenarios` (`purchases`) | `{ id, title, amount, date }`; `title` обязателен | да: расход в прогнозе | только с согласием `statement_offers`: `amount` и месяц, без `title` |
| Отметка онбординга и подсказок | `fc.settings.onboarded`, `fc.settings.hints` | флаги | нет | ничего |

Правила:
- Пользовательский текст (`title` записей, подкатегорий и покупок) выводится только через `textContent`, без `innerHTML`; в журнал событий не попадает (`docs/analytics/metrics.md`, п. 5.8).
- Счета и карты этого банка в «Моих деньгах» приходят из API и в хранилище клиента не копируются; в режиме банка поля «На карте сейчас» и «Траты в день» не редактируются, «Что если тратить меньше» считает вариант без изменения данных банка.
- Согласие «Учитывать выписки и мои планы в предложениях банка» — код `statement_offers` в `fc.consents`, по умолчанию выключено, отзывается в один шаг. Без него ни одна запись из таблицы не участвует в предложениях, а кредит под план покупки считается только по данным банка. В контракте API (`docs/tech/openapi.yaml`) этот тип согласия и приём данных по нему добавляются до пилота.

## 8. Навигация «Назад»

- **История.** Каждый открытый лист — запись в стеке `SHEETS` (`openSheet` → `popSheet`); каждый экран (вкладка) — запись в истории приложения с выбранным днём, вкладкой и прокруткой. В браузере запись дублируется в `history.pushState`, чтобы кнопка браузера работала так же; событие `popstate` вызывает тот же обработчик.
- **Один обработчик.** `handleBack()` в `app/src/app.js` — единая точка для кнопки браузера, системной кнопки Android (`window.FinApp.onBack`), крестика листа и свайпа вниз. Порядок: онбординг → верхний лист (сначала его собственный шаг назад `onBack`, например шаг импорта или режим правки операции) → панель API → предыдущий экран. Возвращает `true`, если нажатие обработано; `false` — только на корневом экране «Календарь».
- **Без потери места.** Возврат восстанавливает выбранный день, вкладку, месяц и прокрутку предыдущего экрана и фокус на кнопке, которая открыла лист. Действия внутри листов (сохранить, принять, удалить) не сбрасывают главный экран.
- **Android.** `MainActivity.onBackPressed` вызывает `window.FinApp.onBack()` через `evaluateJavascript`; при `true` больше ничего не делает, при `false` или если страница ещё не загружена — `WebView.goBack()` или выход из приложения.
- **Проверки.** Сценарии интерфейса (`qa/tools/app_flows.py`): открыть день → лист операции → «Назад» дважды — тот же день и прокрутка; «Назад» на корневом экране в Android — выход. Событие `back_nav` (метрика NF14) — без кодов данных клиента.
