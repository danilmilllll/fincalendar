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
    categories.js         категории трат: MCC → категория, правила по описанию, правки клиента
    bridge.js             связь с Android-оболочкой (на ПК — заглушки)
    statement/            импорт выписок другого банка (PDF, CSV)
      index.js            importStatement() — единая точка входа
      ...                 извлечение текста, разметка таблицы, разбор строк, классификация, маскирование ПДн, сверка
  vendor/
    pdfjs/                pdf.js 3.11.174, legacy-сборка (Apache-2.0) + LICENSE
    fonts/                Manrope (SIL OFL 1.1), woff2 + OFL.txt
  samples/statements/     синтетические выписки (PDF, CSV) и эталоны *.truth.json
  test/                   тесты node --test
android/                  Android-оболочка (Gradle, Java, без сторонних библиотек)
tools/                    служебные скрипты: генерация тестовых выписок, сборка APK, локальный сервер
release/                  готовые APK для установки
decks/                    презентации (HTML → PDF, PPTX)
docs/                     документация: analytics/ — для внешнего читателя, tech/, ux/, security/ — проектная
research/                 доказательная база
qa/                       инструменты проверки, скриншоты, отчёт приёмки
```

## 2. Соглашения о модулях `app/src`

- ES-модули. Разрешены только `export function`, `export const`, `export class` и импорт вида `import { a, b } from './x.js'` (относительный путь). Без `export default`, без динамического `import()`, без побочных эффектов на верхнем уровне, кроме объявления констант.
- Все модули, кроме `app.js` и `bridge.js`, работают без DOM: в браузере, в Android WebView и в Node 18 (тесты, командная строка).
- `build.mjs` склеивает модули в порядке зависимостей, каждый — в своей области видимости, и встраивает в один `<script>`. Данные (`data/*.json`), тексты (`copy.md`), pdf.js, шрифт и тестовые выписки для кнопки «Попробовать на примере» встраиваются в `app/index.html`, поэтому файл работает с диска (`file://`) без сети.
- В собранном файле нет ни одного сетевого адреса, кроме служебного адреса Android-оболочки (раздел 5). Политика CSP в `<meta>`: без `unsafe-eval`, `connect-src` — только `'self' blob: data:` и адрес оболочки.

## 3. Импорт выписки — `app/src/statement/index.js`

```js
importStatement(input, opts) → Promise<ImportResult>
// input: { bytes: Uint8Array, name?: string, mime?: string }  — PDF или CSV
//        { text: string, name?: string }                      — CSV/текст
// opts:  { pdfjs,                 // объект pdf.js (в браузере — globalThis.pdfjsLib, в Node — из app/vendor/pdfjs)
//          today?: 'YYYY-MM-DD',  // для разметки «прошло / будет»
//          knownOps?: Operation[],// операции банка — для поиска дублей
//          password?: string }    // если PDF защищён паролем (вводит клиент)
```

```js
ImportResult = {
  ok: boolean,
  error?: { code: 'not_supported' | 'encrypted' | 'no_text_layer' | 'no_table' | 'too_large' | 'empty', message: string },
  statement: { periodFrom, periodTo, accountMask /* '••1234' или null */, currency: 'RUB',
               openingBalance?, closingBalance?, layout /* код распознанного макета */ },
  operations: Operation[],
  checks: { rowsParsed, rowsSkipped, incomeTotal, expenseTotal,
            declaredIncomeTotal?, declaredExpenseTotal?,   // итоги, напечатанные в выписке
            totalsMatch: true | false | null,              // null — итогов в выписке нет
            balanceChain: true | false | null,             // сходится ли цепочка остатков
            duplicates },                                  // совпадения с knownOps
  redaction: { removed: [{ type, count }], total },        // type: fio, passport, birth_date, address, inn, snils,
                                                           // phone, email, card, account, person_name
  recurring: RecurringCandidate[]                          // регулярные поступления и платежи для календаря
}

Operation = {                     // совместима с transactions в data/mock-bank-api.json
  id, date: 'YYYY-MM-DD', amount,  // + поступление, − списание
  currency: 'RUB',
  type: 'income' | 'card' | 'payment' | 'transfer' | 'cash' | 'fee' | 'refund',
  category,                        // id из app/src/categories.js
  mcc: number | null,
  counterparty,                    // без персональных данных физлиц
  source: 'statement',
  confidence                       // 0..1 — уверенность разбора строки
}
```

Гарантии:
- В `ImportResult` нет ФИО клиента и других физлиц, паспортных данных, даты рождения, адреса, ИНН, СНИЛС, телефонов, e-mail, полных номеров карт и счетов (остаются последние 4 цифры). Тест-инвариант: `JSON.stringify(result)` не содержит ни одного значения из поля `pii` эталона `*.truth.json`.
- Исходные байты и полный текст PDF не сохраняются и не возвращаются; после разбора остаются только операции и отчёт.
- Направление (поступление/списание) определяется по колонкам «приход/расход», знаку суммы, ключевым словам и цепочке остатков; при расхождении итогов `totalsMatch = false` — интерфейс показывает это клиенту.

## 4. Категории — `app/src/categories.js`

```js
CATEGORIES            // [{ id, name, color }] — 12–15 понятных категорий: продукты, кафе и рестораны, транспорт,
                      // авто и АЗС, здоровье, ЖКУ и связь, подписки, развлечения, одежда, дом, образование,
                      // переводы, наличные, прочее
categoryByMcc(mcc)    // → id; диапазоны MCC по ISO 18245
categoryByText(text)  // → { id, confidence } — по описанию операции (для выписок без MCC)
categorize(op, rules) // → id; правила клиента { match, category } важнее автоматики
```

## 5. Мост с Android — `app/src/bridge.js` ↔ `android/`

- Страница в оболочке открывается с адреса `https://appassets.androidplatform.net/index.html`; файлы отдаются из `assets/www/` через `shouldInterceptRequest`. Разрешения `INTERNET` у приложения нет.
- Оболочка добавляет объект `window.FinNative`:
  - `platform()` → `'android'`; `version()` → версия приложения;
  - `openBankApps()` — системный выбор приложения (Intent chooser, `MAIN/LAUNCHER`) с заголовком «Откройте приложение банка»; Финкалендарь не читает список установленных приложений.
- Когда клиент делится файлом (`ACTION_SEND`) или открывает его через Финкалендарь (`ACTION_VIEW`), оболочка вызывает `window.FinApp.onSharedFile({ id, name, mime, size })`; веб-часть забирает байты одноразовым запросом `fetch('https://appassets.androidplatform.net/__shared__/' + id)`, после чего оболочка удаляет файл из памяти.
- Выбор файла — обычный `<input type="file" accept=".pdf,.csv,application/pdf,text/csv">`, оболочка реализует `onShowFileChooser`.
- Вне Android (`window.FinNative` нет) кнопка «Запросить выписку» показывает инструкцию, загрузку файла и «Попробовать на примере».

## 6. Сборка и проверки

| Команда (из корня) | Что делает |
| --- | --- |
| `npm test` | `node --test app/test/` — модель, категории, импорт выписок, маскирование |
| `npm run build` | `node app/build.mjs` → `app/index.html` |
| `npm start` | `node tools/serve.mjs` → http://127.0.0.1:8787, установка как приложение |
| `python tools/android/build_apk.py` | копирует `app/index.html` в оболочку и собирает `release/Finkalendar-<версия>.apk` |

Версия MVP — `3.0.0`; `applicationId` — `ru.kaizen.fincalendar`.
