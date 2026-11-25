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
  ci/                     npm test, шаги CI на своём компьютере (npm run ci:local), проверки в Chrome и контракта API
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
//          today?: 'YYYY-MM-DD',  // для разметки «прошло / будет» и следующей даты регулярных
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
               openingBalance, closingBalance,           // null, если в выписке нет
               layout,                                   // код распознанного макета: 'pdf:table:in-out', 'csv:table:signed'…
               pages },                                  // число страниц PDF; у CSV — null
  operations: Operation[],
  checks: { rowsParsed, rowsSkipped, incomeTotal, expenseTotal,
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
- `window.FinApp.onBack()` — системная кнопка «Назад»: `true`, если страница обработала нажатие сама (закрыла лист или шаг импорта); иначе оболочка идёт назад по истории WebView или закрывается.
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
| `npm run ci:local` | шаги CI на своём компьютере (`--quick` — без Chrome, `--log <файл.md>` — журнал прогона) |
| `node tools/statement-cli.mjs --eval --summary` | разбор синтетических выписок против эталонов и поиск утечек персональных данных (`npm run statement -- --eval --summary`). В CI вывод `--eval` дополнительно проходит строгую сверку `EVAL_GATE` из `ci.yml`: провал — любое расхождение операции с эталоном (не найдена или лишняя, знак, тип, категория, контрагент), а не только итогов |
| `npm run android` | `tools/android/build_apk.py` (python3, python или `py -3`): копирует `app/index.html` в оболочку и собирает `release/Finkalendar-<версия>.apk`; `npm run android -- --check-fresh` — APK собран из текущего `app/index.html` |

Переводы строк задаёт `.gitattributes`: текст — LF в любом клоне, `app/index.html` и примеры выписок — байты как есть. Поэтому сборка, APK и контрольные суммы совпадают побайтно на Windows, Linux и macOS; CI проверяет это заданием `eol`.

Версия MVP — `3.0.0`; `applicationId` — `ru.kaizen.fincalendar`.
