# Безопасность Android-оболочки

Версия 1.0 · 22.11.2026 · команда проекта · проектная документация.

Требования к оболочке `android/`, которая показывает веб-приложение `app/` в WebView, принимает выписки через «Поделиться» и открывает системный выбор приложения банка. Контракт моста и адресов — `docs/tech/contracts.md`, раздел 5; сборка и установка — `docs/tech/android.md`; правила обработки выписок — `docs/security/pii-redaction-spec.md`; принципы и согласия — `docs/analytics/data-protection.md`.

## 1. Что оболочка делает и чего не делает

Делает: показывает `index.html` из ресурсов APK по адресу `https://appassets.androidplatform.net/`, принимает PDF и CSV от других приложений и через выбор файла, по кнопке «Запросить выписку» открывает системный список приложений.

Не делает: не ходит в сеть, не читает список установленных приложений, контакты, SMS, геопозицию, файлы на устройстве; не содержит сторонних библиотек, аналитики, рекламы и push-уведомлений; не хранит файлы выписок.

Поверхность атаки поэтому сводится к четырём точкам: входящий файл, WebView, мост JavaScript ↔ Java и данные приложения на устройстве. Требования ниже закрывают каждую.

## 2. Требования

### 2.1. Разрешения и сеть

| № | Требование | Зачем |
| --- | --- | --- |
| A-1 | В манифесте (в том числе в итоговом, после слияния) нет ни одного `uses-permission`: ни `INTERNET`, ни `ACCESS_NETWORK_STATE`, ни доступа к памяти, ни `QUERY_ALL_PACKAGES`, ни `POST_NOTIFICATIONS` | без `INTERNET` приложение физически не может отправить данные; это проверяется по APK, а не на слово |
| A-2 | `android:usesCleartextTraffic="false"`; по желанию — ещё и `networkSecurityConfig` с `cleartextTrafficPermitted="false"` | вторая линия, если разрешение когда-нибудь добавят |
| A-3 | `shouldInterceptRequest` отвечает только на хост `appassets.androidplatform.net`: файлы из `assets/www/` по белому списку расширений (`.html`, `.js`, `.css`, `.woff2`, `.svg`, `.png`, `.json`, `.webmanifest`) с явным `Content-Type`; путь нормализуется, `..` и `%2e%2e` запрещены. Любой другой адрес — ответ 403 с пустым телом, а не `null` | `null` передал бы запрос в сеть WebView; явный отказ надёжнее |
| A-4 | `shouldOverrideUrlLoading` возвращает `true` для любого адреса вне своего хоста; внешние ссылки не открываются ни в WebView, ни в браузере. В веб-части нет внешних ссылок, поэтому передавать адреса браузеру не нужно; если ссылка понадобится, — только точный адрес из списка в коде оболочки, без параметров | страницу нельзя увести на чужой сайт, где мост был бы доступен чужому коду; данные нельзя вынести и через адрес, открытый во внешнем браузере, — у браузера доступ в интернет есть |
| A-5 | Ответы оболочки содержат `X-Content-Type-Options: nosniff`; ответ `/__shared__/<id>` — ещё и `Cache-Control: no-store` | байты выписки не должны попасть в кэш WebView на диске |

### 2.2. WebView

| № | Требование | Зачем |
| --- | --- | --- |
| B-1 | `setJavaScriptEnabled(true)` и `setDomStorageEnabled(true)` — нужны приложению; `setAllowFileAccess(false)`, `setAllowContentAccess(false)`, `setAllowFileAccessFromFileURLs(false)`, `setAllowUniversalAccessFromFileURLs(false)`, `setGeolocationEnabled(false)`, `setMixedContentMode(MIXED_CONTENT_NEVER_ALLOW)`, `setSupportMultipleWindows(false)`, `setJavaScriptCanOpenWindowsAutomatically(false)`, `setMediaPlaybackRequiresUserGesture(true)` | страница не читает файлы устройства и не открывает окна |
| B-2 | `WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)` — отладка только в debug-сборке | в выпускной сборке содержимое нельзя посмотреть через инструменты разработчика |
| B-3 | `WebChromeClient`: `onPermissionRequest` → `deny()`, геопозиция → отказ; `onShowFileChooser` → `ACTION_OPEN_DOCUMENT` с типами `application/pdf`, `text/csv`, `text/comma-separated-values`; `onConsoleMessage` в выпускной сборке ничего не пишет в журнал | доступ только к файлу, который клиент выбрал сам |
| B-4 | Safe Browsing не отключается (значение по умолчанию) | — |
| B-5 | Страница задаёт CSP в `<meta>` (её формирует сборка `app/build.mjs`): без `'unsafe-eval'` и без внешних источников; `connect-src 'self' blob: data: https://appassets.androidplatform.net`; `frame-src 'none'`; `object-src 'none'`; `base-uri 'none'`; `form-action 'none'`; шрифты, картинки и worker pdf.js — только встроенные (`data:`, `blob:`) | даже если в описание операции попадёт HTML или в PDF — код, ему некуда отправить данные и нечего встроить |

### 2.3. Мост JavaScript ↔ Java

`addJavascriptInterface` делает объект доступным во всех фреймах страницы, а Android не сообщает, из какого фрейма пришёл вызов — так прямо сказано в руководстве Android по безопасности WebView. Поэтому мост — минимальный, а страница — только своя.

| № | Требование |
| --- | --- |
| C-1 | `window.FinNative` содержит только методы из контракта: `platform()`, `version()`, `openBankApps()`, все с `@JavascriptInterface` и без аргументов. Никаких методов для файлов, хранилища, произвольных Intent, URL, команд |
| C-2 | Каждый метод проверяет, что в WebView открыта своя страница — адрес начинается с `https://appassets.androidplatform.net/`; иначе вызов игнорируется. Адрес читается на главном потоке или берётся из признака, который оболочка обновляет в `onPageStarted` и `onPageFinished`. Вместе с A-4 и `frame-src 'none'` это закрывает чужие фреймы |
| C-3 | `openBankApps()` срабатывает не чаще раза в секунду; перед показом выбора адрес страницы проверяется ещё раз на главном потоке |
| C-4 | Вызовы из Java в страницу — только `evaluateJavascript("window.FinApp&&window.FinApp.onSharedFile(" + json + ")")`, где `json` собран `org.json.JSONObject` (входит в Android, не сторонняя библиотека). Никакой склейки строк с данными файла |
| C-5 | В `onSharedFile` поле `name` содержит только безопасное имя по расширению (`statement.pdf` или `statement.csv`), а не исходное имя файла: оно часто содержит ФИО, а веб-части нужно только для определения формата |

```java
// C-2: вызов принимается только со своей страницы
private boolean fromOwnPage() {
  final java.util.concurrent.atomic.AtomicReference<String> url = new java.util.concurrent.atomic.AtomicReference<>();
  final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
  webView.post(() -> { url.set(webView.getUrl()); done.countDown(); });
  try { done.await(500, java.util.concurrent.TimeUnit.MILLISECONDS); } catch (InterruptedException e) { return false; }
  String u = url.get();
  return u != null && u.startsWith("https://appassets.androidplatform.net/");
}

// C-4, C-5: данные в страницу — только через JSONObject
JSONObject f = new JSONObject();
f.put("id", id);                                   // 128 случайных бит, одноразовый
f.put("name", isPdf ? "statement.pdf" : "statement.csv");
f.put("mime", isPdf ? "application/pdf" : "text/csv");
f.put("size", bytes.length);
webView.evaluateJavascript("window.FinApp&&window.FinApp.onSharedFile(" + f + ")", null);
```

### 2.4. Приём файлов

| № | Требование |
| --- | --- |
| D-1 | `intent-filter` для `ACTION_SEND` и `ACTION_VIEW` с типами `application/pdf`, `text/csv`, `text/comma-separated-values`. `android:exported="true"` — только у главной activity (нужно для значка и «Поделиться»), у остальных компонентов — `false`. `launchMode="singleTask"`, повторный файл приходит в `onNewIntent` |
| D-2 | Файл читается через `ContentResolver.openInputStream(uri)` по временному разрешению отправителя; разрешения на память не запрашиваются, `takePersistableUriPermission` не вызывается |
| D-3 | Чтение прекращается на лимите размера (ориентир — 20&nbsp;МБ, условно; совпадает с лимитом модуля импорта) → ошибка `too_large`. Формат определяется по сигнатуре (`%PDF-` или текст для CSV), объявленный MIME — только подсказка |
| D-4 | Байты хранятся только в памяти: таблица `id → byte[]`, `id` — 128 случайных бит из `SecureRandom` (32 шестнадцатеричных знака). Выдача по `/__shared__/<id>` — один раз, затем запись удаляется; повторный запрос — 404. Невостребованный файл удаляется через 10 минут (условно) и при закрытии приложения (`onDestroy`). В `cacheDir`, `filesDir` и общую память файл не пишется |
| D-5 | Одновременно в памяти — не больше 3 файлов (условно): при переполнении удаляется самый старый |
| D-6 | Если файл пришёл до загрузки страницы, вызов `onSharedFile` откладывается до `onPageFinished` |
| D-7 | В выпускной сборке оболочка не пишет в журнал URI, имена, размеры и содержимое файлов (`Log` — только под `BuildConfig.DEBUG`) |

### 2.5. «Запросить выписку»

| № | Требование |
| --- | --- |
| E-1 | `Intent.createChooser(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), "Откройте приложение банка")`. Список показывает система; Финкалендарь его не видит: нет `QUERY_ALL_PACKAGES`, нет `<queries>`, нет `getInstalledPackages` |
| E-2 | Если выбор отменён или приложение не открылось, страница показывает инструкцию и кнопку выбора файла — сценарий не обрывается |

### 2.6. Данные на устройстве и резервные копии

| № | Требование | Зачем |
| --- | --- | --- |
| F-1 | `android:allowBackup="false"` и `android:dataExtractionRules="@xml/data_extraction_rules"`, где в `<cloud-backup>` и `<device-transfer>` исключены все домены (`root`, `file`, `database`, `sharedpref`, `external`) | по документации Android 12, на устройствах некоторых производителей `allowBackup="false"` не отключает перенос данных на новое устройство |
| F-2 | Данные приложения — только `localStorage` WebView в личной папке приложения; удаляются кнопкой «Удалить всё» в приложении, очисткой хранилища в настройках Android и удалением приложения. Состав данных — `docs/analytics/data-protection.md`, раздел 3 | удаление в один шаг |
| F-3 | Рекомендация: при запуске оболочка вызывает `webView.clearCache(true)` | в кэше нечему накапливаться, даже если A-5 нарушат |
| F-4 | Оболочка не пишет в буфер обмена и в общую память | — |

```xml
<!-- res/xml/data_extraction_rules.xml (Android 12+) -->
<data-extraction-rules>
  <cloud-backup>
    <exclude domain="root" path="." /> <exclude domain="file" path="." />
    <exclude domain="database" path="." /> <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
  </cloud-backup>
  <device-transfer>
    <exclude domain="root" path="." /> <exclude domain="file" path="." />
    <exclude domain="database" path="." /> <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
  </device-transfer>
</data-extraction-rules>
```

### 2.7. Экран

| № | Требование |
| --- | --- |
| G-1 | В продакшен-сборке окно получает `WindowManager.LayoutParams.FLAG_SECURE`: содержимое не попадает в снимки экрана, запись экрана и миниатюры недавних приложений |
| G-2 | В демонстрационной сборке для конкурса флаг выключен, чтобы можно было делать скриншоты для презентации. Переключатель — поле сборки (`BuildConfig.SECURE_SCREEN`), а не код; в описании выпуска указано, какая сборка какая |

### 2.8. Подпись, выпуск, обновления

| № | Требование |
| --- | --- |
| H-1 | Демонстрационная подпись — отдельный ключ, сгенерированный локально; он не секрет, описан как демо-ключ и нужен, чтобы APK из CI и локальной сборки ставились поверх друг друга |
| H-2 | Продакшен-подпись — ключ банка в защищённом хранилище секретов CI или в HSM; схема подписи APK v2 и выше; в описании выпуска — SHA-256 сертификата и контрольная сумма APK |
| H-3 | Выпускная сборка: `debuggable=false`, без `testOnly`, без отладочных пунктов меню |
| H-4 | Инструменты сборки фиксированных версий (JDK 17, Gradle 8.7, AGP 8.5.x, build-tools 34.0.0) загружаются только с официальных адресов со сверкой контрольных сумм |
| H-5 | Безопасность страницы зависит от версии Android System WebView, которая обновляется через магазин приложений отдельно от системы. Оболочка читает версию (`WebView.getCurrentWebViewPackage()`, API 26+) и при старой версии (ориентир — ниже 90) предлагает обновить WebView, не блокируя работу. Шаблоны маскирования используют lookbehind в регулярных выражениях — нужен WebView на движке Chromium 62 или новее; на необновлённом WebView страница сообщает, что импорт недоступен, а не падает |
| H-6 | pdf.js работает внутри WebView с `isEvalSupported: false` и без сетевых ресурсов (`docs/security/pii-redaction-spec.md`, раздел 8); вместе с CSP без `'unsafe-eval'` это закрывает исполнение кода из вредоносного PDF |

## 3. Чек-лист проверки

Проверки по APK выполняются на любом компьютере с Android build-tools; проверки на устройстве — на телефоне или эмуляторе. Результаты фиксируются в отчёте приёмки.

| № | Проверка | Команда или действие | Ожидаемый результат |
| --- | --- | --- | --- |
| 1 | Нет разрешений | `aapt2 dump permissions release/Finkalendar-3.0.0.apk` | ни одной строки `uses-permission` |
| 2 | Манифест | `aapt2 dump xmltree --file AndroidManifest.xml release/Finkalendar-3.0.0.apk` | `allowBackup=false`, есть `dataExtractionRules`, `usesCleartextTraffic=false`, нет `debuggable=true`; `exported=true` только у главной activity |
| 3 | Подпись | `apksigner verify --verbose --print-certs release/Finkalendar-3.0.0.apk` | схема v2 (и/или v3) — `true`; сертификат — демо-ключ проекта |
| 4 | Нет внешних адресов | распаковать APK, найти `http://` и `https://` в `assets/www/` | только `https://appassets.androidplatform.net` (и адреса в текстах лицензий) |
| 5 | Работает без сети | включить режим полёта, открыть приложение, импортировать пример выписки | всё работает, ошибок нет |
| 6 | Разрешения на устройстве | `adb shell dumpsys package ru.kaizen.fincalendar` | в разделах `requested permissions` и `runtime permissions` пусто |
| 7 | Импорт через «Поделиться» | из «Файлов» поделиться PDF-примером → Финкалендарь | открывается отчёт «Что мы удалили» |
| 8 | Одноразовая выдача | в debug-сборке после импорта повторить `fetch('/__shared__/<id>')` из консоли | ответ 404 |
| 9 | Навигация и сеть | в debug-сборке из консоли: `location.href='https://example.com'`; добавить на страницу ссылку на `https://example.com` и нажать её пальцем; `fetch('https://example.com')` | адрес страницы не меняется, внешний браузер не открывается; запрос завершается ошибкой |
| 10 | Мост | в debug-сборке: `Object.keys(FinNative)` или перебор `for (k in FinNative)` | только `platform`, `version`, `openBankApps` |
| 11 | Ничего не осталось на диске | debug-сборка (пакет `ru.kaizen.fincalendar.debug`), после импорта: `adb shell run-as ru.kaizen.fincalendar.debug sh -c "grep -rl %PDF . ; find . -name '*.pdf' -o -name '*.csv'"` | пусто |
| 12 | Резервная копия | `adb shell bmgr backupnow ru.kaizen.fincalendar` | резервное копирование для пакета не выполняется |
| 13 | Экран | продакшен-сборка: снимок экрана; список недавних приложений | система отказывает в снимке; миниатюра пустая. Демо-сборка — снимок разрешён (так задумано) |
| 14 | Журнал | `adb logcat -d` после импорта в выпускной сборке | нет URI, имён файлов и содержимого |
| 15 | «Удалить всё» | после импорта: «Мои данные» → «Удалить всё», затем перезапуск | выписок, правок и согласий нет; календарь открывается как в первый раз |
| 16 | CI | сборка APK в CI | шаг проверки падает, если в манифесте появилось любое разрешение |

Проверки 1–4 и 16 автоматизируются в скрипте сборки (`tools/android/build_apk.py`) и в CI; 5–15 выполняются вручную на устройстве, пока нет инструментальных тестов.

## 4. Что меняется для пилота в приложении банка

Оболочка — способ показать MVP на телефоне. В пилоте функция живёт внутри мобильного приложения банка, и требования переносятся так:

- данные клиента защищены входом в приложение банка (код, биометрия); в отдельной оболочке MVP входа нет — это осознанное ограничение демо, данные выписки хранятся только в личной папке приложения;
- `FLAG_SECURE`, запрет резервного копирования, подпись и проверки ИБ — по стандартам приложения банка, которое уже проходит анализ уязвимостей и оценку соответствия;
- разрешение `INTERNET` у приложения банка есть, поэтому изоляция импорта обеспечивается иначе: модуль импорта выполняется в отдельном WebView без моста к сетевым функциям и с CSP без внешних адресов; результат передаётся в приложение только после подтверждения клиентом;
- вместо PDF — открытые API Банка России, когда банк подключится к ним (`docs/analytics/data-protection.md`, раздел 7).

## 5. Допущения

- AS-1. Лимит размера входящего файла — 20&nbsp;МБ (условно); при необходимости меняется вместе с модулем импорта.
- AS-2. Время жизни невостребованного файла в памяти — 5 минут (условно): достаточно, чтобы страница загрузилась, и мало, чтобы файл не «висел».
- AS-3. Демо-сборка для конкурса выпускается без `FLAG_SECURE` ради скриншотов; продакшен-сборка — с флагом.
