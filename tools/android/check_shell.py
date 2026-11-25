#!/usr/bin/env python3
"""Статическая проверка Android-оболочки Финкалендаря — без Android SDK и без сети.

Что проверяется:
  * все XML в android/ разбираются парсером;
  * AndroidManifest.xml: ни одного разрешения, allowBackup=false, usesCleartextTraffic=false, правила
    резервного копирования, наружу открыта только главная activity, у неё taskAffinity="" (защита от подмены
    задачи), приём PDF и CSV через ACTION_SEND и ACTION_VIEW;
  * ресурсы: каждая ссылка R.* из Java и @string/... из XML определена;
  * тексты strings.xml: русский язык, типографские кавычки, неразрывный пробел перед единицами измерения;
  * Java: пакет и имя класса по пути файла, баланс скобок, импорты, настройки WebView и мост (ровно три метода),
    нет записи на диск, чтения списка приложений и журнала вне отладочной сборки; подделанный Intent не роняет
    приложение, а чтение файла ограничено по времени (Future с пределом READ_TIMEOUT_MS);
  * контракт с веб-частью (docs/tech/contracts.md, раздел 5) — сверка с app/src/bridge.js и app/src/app.js:
    адрес оболочки, путь /__shared__/ и формат id, предел размера, accept поля выбора файла, методы FinNative,
    функции FinApp, которые вызывает оболочка (onSharedFile, onBack, onSharedFileError), очередь
    window.__finSharedQueue, вызовы installBridge() и openBankApps() в интерфейсе, CSP собранного app/index.html;
  * Gradle: AGP 8.5, compileSdk/targetSdk 34, minSdk 26, версия 3.0.0, нет сторонних зависимостей,
    обёртка Gradle 8.7 и контрольные суммы её дистрибутива и gradle-wrapper.jar;
  * демо-ключ подписи: SHA-256 файла и отпечаток сертификата (если доступен keytool из JDK);
  * .github/workflows/android.yml: структура (разбор YAML), действия закреплены хешами коммитов с версией
    в комментарии, нет curl и wget.

Использование:
  python tools/android/check_shell.py                 # исходники оболочки
  python tools/android/check_shell.py --strict        # предупреждения считаются ошибками
  python tools/android/check_shell.py --manifest-xml android/app/build/intermediates/merged_manifests/release/AndroidManifest.xml --release
                                                       # итоговый manifest из сборки теми же правилами

Код выхода: 0 — ошибок нет, 1 — есть ошибки.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import pathlib
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[2]
ANDROID = ROOT / "android"
APP = ANDROID / "app"
MAIN = APP / "src" / "main"
JAVA_DIR = MAIN / "java"
RES = MAIN / "res"
MANIFEST = MAIN / "AndroidManifest.xml"
WORKFLOW = ROOT / ".github" / "workflows" / "android.yml"
# Веб-сторона моста: читается только для сверки контракта
BRIDGE_JS = ROOT / "app" / "src" / "bridge.js"
APP_JS = ROOT / "app" / "src" / "app.js"
WEB_INDEX = ROOT / "app" / "index.html"
KEYSTORE = ANDROID / "keystore" / "fincalendar-demo.p12"
# Отпечаток сертификата и SHA-256 файла демо-ключа (не формат sha256sum: это не контрольная сумма .p12)
KEYSTORE_FP = ANDROID / "keystore" / "fincalendar-demo.cert-sha256.txt"

A = "{http://schemas.android.com/apk/res/android}"
PACKAGE = "ru.kaizen.fincalendar"
GRADLE_VERSION = "8.7"
# Контрольные суммы с services.gradle.org: gradle-8.7-bin.zip.sha256 и gradle-8.7-wrapper.jar.sha256
GRADLE_DIST_SHA256 = "544c35d6bd849ae8a5ed0bcea39ba677dc40f49df7d1835561582da2009b961d"
GRADLE_WRAPPER_JAR_SHA256 = "cb0da6751c2b753a16ac168bb354870ebb1e162e9083f116729cec9c781156b8"
STATEMENT_TYPES = {"application/pdf", "text/csv", "text/comma-separated-values"}
BRIDGE_METHODS = {"platform", "version", "openBankApps"}
BACKUP_DOMAINS = {"root", "file", "database", "sharedpref", "external"}
SKIP_DIRS = {"build", ".gradle", ".idea", ".toolchain", ".cxx"}

# Классы Android и Java, которые встречаются в оболочке: используешь — импортируй
KNOWN_CLASSES = {
    "Activity", "ActivityNotFoundException", "AlertDialog", "AssetManager", "Bitmap", "Build", "Bundle",
    "ByteArrayInputStream", "ByteArrayOutputStream", "ClipData", "Collections", "ComponentName", "ConsoleMessage",
    "ContentResolver", "Context", "Cursor", "ExecutorService", "Executors", "FrameLayout", "GeolocationPermissions",
    "Handler", "HashMap", "HashSet", "InputStream", "Intent", "IOException", "Iterator", "JavascriptInterface",
    "JSONArray", "JSONException", "JSONObject", "LinkedHashMap", "LinkedHashSet", "List", "ArrayList", "Locale",
    "Log", "Looper", "Map", "Matcher", "Message", "MimeTypeMap", "OpenableColumns", "PackageInfo", "Parcelable",
    "Pattern", "PermissionRequest", "RenderProcessGoneDetail", "SecureRandom", "ServiceWorkerClient",
    "ServiceWorkerController", "ServiceWorkerWebSettings", "Set", "StandardCharsets", "SuppressLint", "SystemClock",
    "Toast", "Uri", "ValueCallback", "View", "ViewGroup", "WeakReference", "WebChromeClient", "WebResourceRequest",
    "WebResourceResponse", "WebSettings", "WebView", "WebViewClient", "WindowManager", "Arrays", "Objects",
    "AssetFileDescriptor", "CancellationSignal", "Callable", "CancellationException", "Closeable", "ExecutionException",
    "Future", "RejectedExecutionException", "TimeUnit", "TimeoutException",
}
JAVA_LANG = {
    "String", "StringBuilder", "Math", "System", "Object", "Integer", "Long", "Boolean", "Character", "Byte",
    "Short", "Float", "Double", "Number", "CharSequence", "Exception", "RuntimeException", "Error", "Throwable",
    "IllegalArgumentException", "IllegalStateException", "NullPointerException", "SecurityException",
    "InterruptedException", "Thread", "Runnable", "Override", "SuppressWarnings", "Deprecated", "Class", "Void",
    "Iterable", "AutoCloseable", "Comparable", "Enum", "FunctionalInterface", "SafeVarargs",
}
# Вложенные классы, доступные без import через наследование (ShellChromeClient extends WebChromeClient)
INHERITED_NESTED = {"FileChooserParams"}

FORBIDDEN_JAVA = [
    (r"setAllowFileAccess\(\s*true", "WebView: доступ к файлам должен быть выключен"),
    (r"setAllowContentAccess\(\s*true", "WebView: доступ к content:// должен быть выключен"),
    (r"setAllowFileAccessFromFileURLs\(\s*true", "WebView: доступ из file:// должен быть выключен"),
    (r"setAllowUniversalAccessFromFileURLs\(\s*true", "WebView: universal access должен быть выключен"),
    (r"MIXED_CONTENT_(ALWAYS_ALLOW|COMPATIBILITY_MODE)", "WebView: смешанное содержимое запрещено"),
    (r"setSafeBrowsingEnabled\(\s*false", "WebView: Safe Browsing не выключается"),
    (r"setWebContentsDebuggingEnabled\(\s*true", "WebView: отладка только в debug-сборке"),
    (r"QUERY_ALL_PACKAGES|getInstalledPackages|getInstalledApplications|queryIntentActivities",
     "список установленных приложений не читается"),
    (r"FileOutputStream|openFileOutput|getExternalFilesDir|getExternalStorage|getCacheDir|getFilesDir"
     r"|getSharedPreferences|SQLiteDatabase", "файлы выписок и данные клиента не пишутся на диск"),
    (r"\"http://", "адреса http:// (без шифрования) запрещены"),
    (r"addJavascriptInterface\([^)]*\"(?!FinNative)", "мост называется только FinNative"),
    (r"CATEGORY_BROWSABLE|openInBrowser|CustomTabs",
     "адреса из страницы не передаются внешнему браузеру (docs/security/android-security.md, A-4)"),
    (r"setDownloadListener", "загрузки файлов со страницы оболочке не нужны"),
]
REQUIRED_JAVA = [
    (r"setAllowFileAccess\(\s*false", "WebView: setAllowFileAccess(false)"),
    (r"setAllowContentAccess\(\s*false", "WebView: setAllowContentAccess(false)"),
    (r"setAllowFileAccessFromFileURLs\(\s*false", "WebView: setAllowFileAccessFromFileURLs(false)"),
    (r"setAllowUniversalAccessFromFileURLs\(\s*false", "WebView: setAllowUniversalAccessFromFileURLs(false)"),
    (r"MIXED_CONTENT_NEVER_ALLOW", "WebView: MIXED_CONTENT_NEVER_ALLOW"),
    (r"setWebContentsDebuggingEnabled\(\s*BuildConfig\.DEBUG\s*\)", "отладка WebView только в debug-сборке"),
    (r"shouldInterceptRequest", "страница отдаётся через shouldInterceptRequest"),
    (r"shouldOverrideUrlLoading", "навигация за пределы своего адреса перехватывается"),
    (r"onShowFileChooser", "выбор файла: onShowFileChooser"),
    (r"ACTION_OPEN_DOCUMENT", "выбор файла: ACTION_OPEN_DOCUMENT"),
    (r"Intent\.createChooser", "«Запросить выписку»: системный выбор приложения"),
    (r"CATEGORY_LAUNCHER", "выбор среди приложений рабочего стола (MAIN/LAUNCHER)"),
    (r"onBackPressed", "кнопка «Назад»"),
    (r"goBack\(\)", "«Назад» по истории WebView"),
    (r"FLAG_SECURE", "запрет снимков экрана включается параметром сборки"),
    (r"onRenderProcessGone", "сбой процесса отрисовки не роняет приложение"),
    (r"appassets\.androidplatform\.net", "адрес страницы оболочки"),
    (r"/__shared__/", "одноразовая выдача файла"),
    (r"onSharedFile", "передача файла веб-части: FinApp.onSharedFile"),
]


class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.passed = 0

    def check(self, cond: bool, msg: str, warn: bool = False) -> bool:
        if cond:
            self.passed += 1
        elif warn:
            self.warnings.append(msg)
        else:
            self.errors.append(msg)
        return cond

    def error(self, msg: str) -> None:
        self.errors.append(msg)

    def warn(self, msg: str) -> None:
        self.warnings.append(msg)


def rel(path: pathlib.Path) -> str:
    try:
        return path.resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return str(path)


def walk(base: pathlib.Path, pattern: str):
    for p in sorted(base.rglob(pattern)):
        parts = set(p.relative_to(base).parts[:-1])
        if not parts & SKIP_DIRS:
            yield p


# ----------------------------------------------------------------------------------------------
# XML и manifest
# ----------------------------------------------------------------------------------------------

def check_xml(rep: Report) -> dict[pathlib.Path, ET.ElementTree]:
    docs: dict[pathlib.Path, ET.ElementTree] = {}
    for p in walk(ANDROID, "*.xml"):
        try:
            docs[p] = ET.parse(p)
        except ET.ParseError as e:
            rep.error(f"{rel(p)}: XML не разбирается: {e}")
    rep.check(len(docs) >= 10, f"android/: найдено только {len(docs)} XML-файлов")
    return docs


def _names(elements, attr="name"):
    return {e.get(A + attr) for e in elements}


def check_manifest(rep: Report, tree: ET.ElementTree, label: str, merged: bool = False, release: bool = False,
                   package: str = PACKAGE) -> None:
    root = tree.getroot()
    perms = sorted(e.get(A + "name") or "?" for e in root.iter()
                   if e.tag in ("uses-permission", "uses-permission-sdk-23", "permission", "permission-group"))
    rep.check(not perms, f"{label}: разрешений быть не должно, найдено: {', '.join(perms)}")
    rep.check(root.find("queries") is None, f"{label}: блок <queries> не нужен — список приложений не читается")
    rep.check(root.get("package") in (None, PACKAGE) if not merged else root.get("package") == package,
              f"{label}: package должен быть {package} (в исходнике — только namespace в Gradle)")
    app = root.find("application")
    if not rep.check(app is not None, f"{label}: нет <application>"):
        return
    rep.check(app.get(A + "allowBackup") == "false", f"{label}: android:allowBackup должен быть false")
    rep.check(app.get(A + "usesCleartextTraffic") == "false", f"{label}: android:usesCleartextTraffic должен быть false")
    rep.check(bool(app.get(A + "dataExtractionRules")), f"{label}: нет android:dataExtractionRules (Android 12+)")
    rep.check(bool(app.get(A + "fullBackupContent")), f"{label}: нет android:fullBackupContent (Android 8–11)")
    if release:
        rep.check(app.get(A + "debuggable") in (None, "false"), f"{label}: release-сборка не должна быть debuggable")
    rep.check(app.get(A + "networkSecurityConfig") is None or merged,
              f"{label}: networkSecurityConfig не нужен — сети у приложения нет", warn=True)

    components = [e for e in app if e.tag in ("activity", "activity-alias", "service", "receiver", "provider")]
    for e in components:
        if e.find("intent-filter") is not None:
            rep.check(e.get(A + "exported") is not None,
                      f"{label}: {e.get(A + 'name')}: при intent-filter обязателен android:exported (Android 12+)")
    exported = [e for e in components if e.get(A + "exported") == "true"]
    names = [e.get(A + "name") for e in exported]
    main_ok = len(exported) == 1 and names[0] in (".MainActivity", PACKAGE + ".MainActivity")
    rep.check(main_ok, f"{label}: наружу открыта должна быть только MainActivity, сейчас: {names}")
    providers = [e.get(A + "name") for e in components if e.tag == "provider"]
    rep.check(not providers, f"{label}: провайдеры данных не нужны: {providers}")
    if not exported:
        return
    main = exported[0]
    rep.check(main.get(A + "launchMode") == "singleTask",
              f"{label}: MainActivity — launchMode singleTask, чтобы выписка не открывала второй экран", warn=True)
    # D-8: без привязки к задаче по имени пакета чужая activity с тем же taskAffinity не встроится в задачу
    # Финкалендаря (StrandHogg); значение на <application> не считается — оно меняется у всех экранов сразу
    rep.check(main.get(A + "taskAffinity") == "",
              f"{label}: у MainActivity нужен android:taskAffinity=\"\" — защита от подмены задачи "
              "(StrandHogg, docs/security/android-security.md, D-8)")
    rep.check(app.get(A + "allowTaskReparenting") in (None, "false") and main.get(A + "allowTaskReparenting") in (None, "false"),
              f"{label}: allowTaskReparenting не нужен — экран не переносится в чужую задачу")

    def actions(f):
        return _names(f.findall("action"))

    def categories(f):
        return _names(f.findall("category"))

    def mimes(f):
        return {d.get(A + "mimeType") for d in f.findall("data") if d.get(A + "mimeType")}

    def schemes(f):
        return {d.get(A + "scheme") for d in f.findall("data") if d.get(A + "scheme")}

    filters = main.findall("intent-filter")
    rep.check(any("android.intent.action.MAIN" in actions(f) and "android.intent.category.LAUNCHER" in categories(f)
                  for f in filters), f"{label}: нет запуска с рабочего стола (MAIN/LAUNCHER)")
    send = [f for f in filters if "android.intent.action.SEND" in actions(f)]
    view = [f for f in filters if "android.intent.action.VIEW" in actions(f)]
    rep.check(len(send) == 1 and mimes(send[0]) == STATEMENT_TYPES
              and "android.intent.category.DEFAULT" in categories(send[0]),
              f"{label}: ACTION_SEND — ровно один фильтр с DEFAULT и типами {sorted(STATEMENT_TYPES)}")
    rep.check(len(view) == 1 and mimes(view[0]) == STATEMENT_TYPES and schemes(view[0]) == {"content"}
              and "android.intent.category.DEFAULT" in categories(view[0]),
              f"{label}: ACTION_VIEW — один фильтр: DEFAULT, только content:// и типы {sorted(STATEMENT_TYPES)}")
    rep.check(all("android.intent.category.BROWSABLE" not in categories(f) for f in filters),
              f"{label}: BROWSABLE не нужен — ссылки из браузера оболочка не открывает")
    rep.check(all("android.intent.action.SEND_MULTIPLE" not in actions(f) for f in filters),
              f"{label}: SEND_MULTIPLE не поддерживается веб-частью")

    if merged:
        sdk = root.find("uses-sdk")
        rep.check(sdk is not None and sdk.get(A + "minSdkVersion") == "26" and sdk.get(A + "targetSdkVersion") == "34",
                  f"{label}: uses-sdk — minSdk 26 и targetSdk 34")
        rep.check(root.get(A + "versionName", "").startswith("3.0.0"), f"{label}: versionName 3.0.0")


def check_backup_rules(rep: Report, docs) -> None:
    path = RES / "xml" / "data_extraction_rules.xml"
    tree = docs.get(path)
    if not rep.check(tree is not None, f"{rel(path)}: нет файла правил резервного копирования"):
        return
    root = tree.getroot()
    for section in ("cloud-backup", "device-transfer"):
        node = root.find(section)
        excluded = {e.get("domain") for e in node.findall("exclude") if e.get("path") == "."} if node is not None else set()
        rep.check(excluded >= BACKUP_DOMAINS,
                  f"{rel(path)}: в <{section}> исключены не все области: нет {sorted(BACKUP_DOMAINS - excluded)}")
    legacy = RES / "xml" / "backup_rules.xml"
    tree = docs.get(legacy)
    if rep.check(tree is not None and tree.getroot().tag == "full-backup-content",
                 f"{rel(legacy)}: нет правил full-backup-content для Android 8–11"):
        excluded = {e.get("domain") for e in tree.getroot().findall("exclude") if e.get("path") == "."}
        rep.check(excluded >= BACKUP_DOMAINS,
                  f"{rel(legacy)}: исключены не все области: нет {sorted(BACKUP_DOMAINS - excluded)}")


# ----------------------------------------------------------------------------------------------
# Ресурсы и тексты
# ----------------------------------------------------------------------------------------------

MIN_SDK = 26
DENSITIES = {"ldpi", "mdpi", "tvdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi", "nodpi", "anydpi"}


def is_base_qualifier(qual: str) -> bool:
    """Квалификаторы, которые подходят любому устройству приложения: плотность и версия API не выше minSdk."""
    for part in filter(None, qual.split("-")):
        m = re.fullmatch(r"v(\d+)", part)
        if not (part in DENSITIES or (m and int(m.group(1)) <= MIN_SDK)):
            return False
    return True


def collect_resources(docs) -> tuple[dict[str, set[str]], dict[str, set[str]]]:
    """Ресурсы, доступные на любом устройстве, и варианты с квалификаторами (values-night и т. п.)."""
    base: dict[str, set[str]] = {}
    qualified: dict[str, set[str]] = {}
    for p in walk(RES, "*"):
        if not p.is_file():
            continue
        folder = p.parent.name
        kind, _, qual = folder.partition("-")
        target = base if is_base_qualifier(qual) else qualified
        if kind == "values":
            tree = docs.get(p)
            if tree is None:
                continue
            for e in tree.getroot():
                tag = "color" if e.tag == "color" else e.tag
                if e.tag == "item" and e.get("type"):
                    tag = e.get("type")
                if e.get("name"):
                    target.setdefault(tag, set()).add(e.get("name"))
        else:
            target.setdefault(kind, set()).add(p.name.split(".")[0])
    return base, qualified


def strip_java(source: str, keep_strings: bool = False) -> str:
    """Убирает комментарии (и строки, если keep_strings=False), сохраняя переводы строк."""
    out = []
    i, n = 0, len(source)
    while i < n:
        c = source[i]
        nxt = source[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            j = source.find("\n", i)
            i = n if j < 0 else j
            continue
        if c == "/" and nxt == "*":
            j = source.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append("\n" * source.count("\n", i, j))
            i = j
            continue
        if c in "\"'":
            j = i + 1
            while j < n and source[j] != c:
                j += 2 if source[j] == "\\" else 1
            j = min(j + 1, n)
            out.append(source[i:j] if keep_strings else c + c)
            i = j
            continue
        out.append(c)
        i += 1
    return "".join(out)


def check_resources(rep: Report, docs, java_sources: dict[pathlib.Path, str]) -> None:
    base, qualified = collect_resources(docs)
    for kind, names in qualified.items():
        missing = names - base.get(kind, set())
        rep.check(not missing, f"res: ресурсы {kind} есть только в вариантах с квалификатором: {sorted(missing)}")

    refs: list[tuple[str, str, str]] = []
    for path, src in java_sources.items():
        code = strip_java(src)
        for m in re.finditer(r"(?<![\w.])R\.(\w+)\.(\w+)", code):
            refs.append((m.group(1), m.group(2), rel(path)))
    for path in list(docs):
        text = path.read_text(encoding="utf-8")
        for m in re.finditer(r"@(?!android:)(string|color|xml|drawable|mipmap|style|layout|dimen|raw|integer|bool)/([\w.]+)", text):
            refs.append((m.group(1), m.group(2), rel(path)))
    for kind, name, where in refs:
        rep.check(name in base.get(kind, set()), f"{where}: ссылка на неопределённый ресурс {kind}/{name}")
    rep.check(len(refs) >= 20, f"res: слишком мало ссылок на ресурсы ({len(refs)}) — проверка не сработала")

    used = {(k, n) for k, n, _ in refs}
    for name in sorted(base.get("string", set())):
        rep.check(("string", name) in used, f"strings.xml: строка {name} нигде не используется", warn=True)

    for kind in ("mipmap", "drawable"):
        for name in ("ic_launcher", "ic_launcher_round") if kind == "mipmap" else (
                "ic_launcher_background", "ic_launcher_foreground", "ic_launcher_monochrome"):
            rep.check(name in base.get(kind, set()), f"res: нет {kind}/{name} (адаптивный значок)")
    for icon in ("ic_launcher.xml", "ic_launcher_round.xml"):
        tree = docs.get(RES / "mipmap-anydpi" / icon)
        if rep.check(tree is not None, f"res/mipmap-anydpi/{icon}: нет адаптивного значка"):
            layers = {e.tag for e in tree.getroot()}
            rep.check(layers >= {"background", "foreground", "monochrome"},
                      f"res/mipmap-anydpi/{icon}: нужны слои background, foreground, monochrome")


def check_strings(rep: Report, docs) -> None:
    path = RES / "values" / "strings.xml"
    tree = docs.get(path)
    if not rep.check(tree is not None, f"{rel(path)}: нет файла строк"):
        return
    strings = {e.get("name"): (e.text or "") for e in tree.getroot().findall("string")}
    rep.check(strings.get("app_name") == "Финкалендарь", f"{rel(path)}: app_name должен быть «Финкалендарь»")
    rep.check(strings.get("chooser_bank_apps") == "Откройте приложение банка",
              f"{rel(path)}: заголовок выбора — «Откройте приложение банка» (docs/tech/contracts.md, раздел 5)")
    for name, text in strings.items():
        where = f"{rel(path)}: {name}"
        rep.check(text == text.strip(), f"{where}: пробелы в начале или в конце")
        rep.check(re.search(r"[А-Яа-яЁё]", text) is not None, f"{where}: текст не на русском")
        rep.check('"' not in text and "'" not in text, f"{where}: прямые кавычки — нужны «ёлочки»")
        rep.check(" - " not in text and "--" not in text, f"{where}: дефис вместо тире —")
        rep.check("..." not in text, f"{where}: три точки вместо многоточия …")
        rep.check(re.search(r"\d[ \t]+(МБ|КБ|ГБ|₽|%)", text) is None,
                  f"{where}: перед единицей измерения нужен неразрывный пробел \\u00A0")
        rep.check(not re.search(r"(?i)\bбанк[а-я]*\s+[«\"]", text), f"{where}: названий банков быть не должно")


# ----------------------------------------------------------------------------------------------
# Java
# ----------------------------------------------------------------------------------------------

def check_java(rep: Report) -> dict[pathlib.Path, str]:
    sources = {p: p.read_text(encoding="utf-8") for p in walk(JAVA_DIR, "*.java")}
    rep.check(len(sources) >= 5, f"java: найдено только {len(sources)} файлов")
    own = {p.stem for p in sources} | {"BuildConfig", "R"}
    nested: set[str] = set()
    for src in sources.values():
        nested |= set(re.findall(r"\b(?:class|interface|enum)\s+(\w+)", strip_java(src)))
    all_code = ""
    for path, src in sources.items():
        where = rel(path)
        code = strip_java(src)
        code_with_strings = strip_java(src, keep_strings=True)
        all_code += code_with_strings + "\n"
        pkg = re.search(r"^\s*package\s+([\w.]+)\s*;", code, re.M)
        expected_pkg = ".".join(path.parent.relative_to(JAVA_DIR).parts)
        rep.check(pkg is not None and pkg.group(1) == expected_pkg, f"{where}: package должен быть {expected_pkg}")
        rep.check(expected_pkg == PACKAGE, f"{where}: файл вне пакета {PACKAGE}")
        top = re.search(r"^(?:public\s+)?(?:final\s+|abstract\s+)*(?:class|interface|enum)\s+(\w+)", code, re.M)
        rep.check(top is not None and top.group(1) == path.stem, f"{where}: имя класса должно совпадать с именем файла")
        for open_c, close_c in ("{}", "()", "[]"):
            rep.check(code.count(open_c) == code.count(close_c),
                      f"{where}: не сходятся скобки {open_c}{close_c}: {code.count(open_c)} и {code.count(close_c)}")
        imports = re.findall(r"^\s*import\s+(static\s+)?([\w.]+)\s*;", code, re.M)
        imported = {name.rsplit(".", 1)[-1] for static, name in imports if not static}
        body = re.sub(r"^\s*(package|import)\s+[^;]+;", "", code, flags=re.M)
        identifiers = set(re.findall(r"(?<![\w.])([A-Z]\w*)", body))
        for name in sorted(identifiers & KNOWN_CLASSES):
            rep.check(name in imported or name in own or name in nested,
                      f"{where}: класс {name} используется без import")
        for name in sorted(imported):
            rep.check(re.search(r"(?<![\w.])" + re.escape(name) + r"\b", body) is not None,
                      f"{where}: import {name} не используется", warn=True)
        unknown = sorted(identifiers - KNOWN_CLASSES - imported - own - nested - JAVA_LANG - INHERITED_NESTED
                         - {i for i in identifiers if i.isupper() or "_" in i})
        rep.check(not unknown, f"{where}: незнакомые классы (проверьте import): {unknown}", warn=True)
        for m in re.finditer(r"\bLog\.[vdiwe]\(", code):
            before = code[max(0, m.start() - 400):m.start()]
            rep.check("if (BuildConfig.DEBUG)" in before,
                      f"{where}: журнал Log.* только внутри if (BuildConfig.DEBUG) — данные клиента не пишутся в logcat")
        rep.check("printStackTrace" not in code, f"{where}: printStackTrace пишет в системный журнал")

    for pattern, msg in FORBIDDEN_JAVA:
        found = re.search(pattern, all_code)
        rep.check(found is None, f"java: {msg} (найдено: {found.group(0) if found else ''})")
    for pattern, msg in REQUIRED_JAVA:
        rep.check(re.search(pattern, all_code) is not None, f"java: нет обязательного — {msg}")
    rep.check(len(re.findall(r"\baddJavascriptInterface\(", all_code)) == 1, "java: мост добавляется ровно один раз")

    check_navigation_and_names(rep, sources)
    check_incoming_robustness(rep, sources)

    bridge = JAVA_DIR.joinpath(*PACKAGE.split("."), "NativeBridge.java")
    if rep.check(bridge in sources, "java: нет NativeBridge.java"):
        code = strip_java(sources[bridge], keep_strings=True)
        methods = set(re.findall(r"@JavascriptInterface\s+public\s+[\w<>\[\]]+\s+(\w+)\s*\(", code))
        rep.check(methods == BRIDGE_METHODS, f"NativeBridge: методы моста должны быть {sorted(BRIDGE_METHODS)}, сейчас {sorted(methods)}")
        rep.check(code.count("@JavascriptInterface") == len(BRIDGE_METHODS), "NativeBridge: лишние методы @JavascriptInterface")
        rep.check('"FinNative"' in code, "NativeBridge: имя объекта — FinNative")
        rep.check(code.count("isTrustedPage()") >= 2 or code.count("trusted()") >= 2,
                  "NativeBridge: каждый метод проверяет, что вызов пришёл со своей страницы")
    return sources


def method_body(code: str, name: str) -> str | None:
    """Тело метода name (код без комментариев и строк): от «{» после заголовка до парной «}»."""
    m = re.search(r"\b" + re.escape(name) + r"\s*\([^;{]*\)\s*(?:throws\s+[\w.,\s]+)?\{", code)
    if not m:
        return None
    depth, i = 0, m.end() - 1
    while i < len(code):
        if code[i] == "{":
            depth += 1
        elif code[i] == "}":
            depth -= 1
            if depth == 0:
                return code[m.end():i]
        i += 1
    return None


def check_navigation_and_names(rep: Report, sources: dict[pathlib.Path, str]) -> None:
    """A-4: чужой адрес не открывается нигде; C-5: в страницу уходит только нейтральное имя файла."""
    main = JAVA_DIR.joinpath(*PACKAGE.split("."), "MainActivity.java")
    incoming = JAVA_DIR.joinpath(*PACKAGE.split("."), "IncomingFiles.java")
    main_code = strip_java(sources.get(main, ""))
    body = method_body(main_code, "shouldOverrideUrlLoading")
    if rep.check(body is not None, "MainActivity: нет shouldOverrideUrlLoading"):
        compact = re.sub(r"\s+", "", body)
        rep.check(re.search(r"\b(startActivity\w*|Intent)\b", body) is None and "openStore" not in body,
                  "MainActivity.shouldOverrideUrlLoading: адрес со страницы не уходит в другие приложения и браузер (A-4)")
        rep.check(compact == "return!AppAssetServer.isOwnUrl(request.getUrl());",
                  "MainActivity.shouldOverrideUrlLoading: свой адрес — в WebView, любой другой — отказ (return true)")
    # C-5: имя файла в FinApp.onSharedFile — statement.pdf или statement.csv, исходное имя дальше IncomingFiles не уходит
    rep.check(java_const(sources, "IncomingFiles", "NAME_PDF") == "statement.pdf"
              and java_const(sources, "IncomingFiles", "NAME_CSV") == "statement.csv",
              "IncomingFiles: нейтральные имена statement.pdf и statement.csv (C-5)")
    result_cls = re.search(r"\bclass\s+Result\b(.*?)\n    \}", strip_java(sources.get(incoming, "")), re.S)
    rep.check(result_cls is not None and re.search(r"\bString\s+name\b", result_cls.group(1)) is None,
              "IncomingFiles.Result: исходного имени файла в результате чтения нет (C-5)")
    puts = re.findall(r'meta\.put\(\s*"name"\s*,\s*([^;]+)\);', strip_java(sources.get(main, ""), keep_strings=True))
    rep.check(len(puts) == 1 and re.sub(r"\s+", "", puts[0]) == "IncomingFiles.nameFor(result.mime)",
              f"MainActivity: в onSharedFile имя файла — IncomingFiles.nameFor(result.mime) (C-5), сейчас {puts}")
    body = method_body(strip_java(sources.get(incoming, ""), keep_strings=True), "nameFor")
    rep.check(body is not None and re.sub(r"\s+", "", body) == "returnMIME_PDF.equals(mime)?NAME_PDF:NAME_CSV;",
              "IncomingFiles.nameFor: имя — только по типу содержимого")


def check_incoming_robustness(rep: Report, sources: dict[pathlib.Path, str]) -> None:
    """Экран открыт другим приложениям: подделанный Intent не роняет приложение, а зависший источник файла
    не держит приём бесконечно — по истечении READ_TIMEOUT_MS страница получает ошибку read_failed."""
    main = JAVA_DIR.joinpath(*PACKAGE.split("."), "MainActivity.java")
    incoming = JAVA_DIR.joinpath(*PACKAGE.split("."), "IncomingFiles.java")
    main_code = strip_java(sources.get(main, ""))
    in_code = strip_java(sources.get(incoming, ""))
    handle = method_body(main_code, "handleIntent")
    compact = re.sub(r"\s+", "", handle or "")
    # Разбор extras (getParcelableExtra, getCharSequenceExtra) — только внутри try с catch (RuntimeException)
    guarded = re.search(r"try\{[^{}]*IncomingFiles\.sourceOf\(intent\);\}catch\(RuntimeException\w+\)\{"
                        r"[^{}]*reportShareError\(IncomingFiles\.ERROR_READ_FAILED\);return;\}", compact)
    rep.check(handle is not None and guarded is not None and compact.count("IncomingFiles.sourceOf(") == 1,
              "MainActivity.handleIntent: IncomingFiles.sourceOf(intent) — внутри try/catch (RuntimeException) "
              "с reportShareError(read_failed): подделанный Intent (BadParcelableException) не роняет приложение")
    rep.check("IncomingFiles.readWithin(io,getContentResolver(),source,IncomingFiles.READ_TIMEOUT_MS)" in compact
              and "IncomingFiles.read(" not in compact,
              "MainActivity.handleIntent: файл читается через IncomingFiles.readWithin(…, READ_TIMEOUT_MS) — с пределом времени")
    # handleIntent ждёт readWithin внутри задачи того же пула: в пуле на один поток вложенное чтение не начнётся,
    # и каждый файл кончался бы ошибкой read_failed по истечении срока
    pool = re.search(r"\bExecutorService\s+io\s*=\s*Executors\.(\w+)\(", main_code)
    rep.check(pool is not None and pool.group(1) == "newCachedThreadPool",
              "MainActivity.io — Executors.newCachedThreadPool(): чтение файла — вложенная задача того же пула, "
              f"пулу на один поток её не выполнить, сейчас {pool.group(1) if pool else 'не найдено'}")
    timeout = java_const(sources, "IncomingFiles", "READ_TIMEOUT_MS")
    rep.check(isinstance(timeout, int) and 5_000 <= timeout <= 120_000,
              f"IncomingFiles.READ_TIMEOUT_MS — от 5 до 120 секунд, сейчас {timeout}")
    within = re.sub(r"\s+", "", method_body(in_code, "readWithin") or "")
    rep.check("pool.submit(reading)" in within and "task.get(timeoutMs,TimeUnit.MILLISECONDS)" in within,
              "IncomingFiles.readWithin: чтение — задачей пула, ожидание — Future.get(timeoutMs, MILLISECONDS)")
    on_timeout = re.search(r"catch\(TimeoutException\w+\)\{([^{}]*)\}", within)
    rep.check(on_timeout is not None and "reading.abort();" in on_timeout.group(1)
              and "returnResult.fail(ERROR_READ_FAILED);" in on_timeout.group(1),
              "IncomingFiles.readWithin: по истечении срока — abort() (закрыть файл, отменить запросы) и ошибка read_failed")
    abort = re.sub(r"\s+", "", method_body(in_code, "abort") or "")
    rep.check("signal.cancel();" in abort and "closeQuietly(open);" in abort,
              "IncomingFiles.Reading.abort: отменяет запросы к провайдеру (CancellationSignal) и закрывает открытый файл")
    read = re.sub(r"\s+", "", method_body(in_code, "read") or "")
    rep.check("reading.signal" in read and "openAssetFileDescriptor(uri,\"\",reading.signal)" in read
              and "reading.track(file)" in read and "openInputStream(" not in read,
              "IncomingFiles.read: запрос имени и открытие файла — с CancellationSignal, открытый файл известен abort()")


# ----------------------------------------------------------------------------------------------
# Контракт с веб-частью: app/src/bridge.js и app/src/app.js ↔ оболочка (docs/tech/contracts.md, раздел 5)
# ----------------------------------------------------------------------------------------------

def _java_unescape(text: str) -> str:
    return re.sub(r"\\(u[0-9a-fA-F]{4}|.)",
                  lambda m: chr(int(m.group(1)[1:], 16)) if m.group(1).startswith("u") and len(m.group(1)) == 5
                  else {"n": "\n", "t": "\t", "r": "\r"}.get(m.group(1), m.group(1)), text)


def java_const(sources: dict[pathlib.Path, str], cls: str, name: str, depth: int = 0):
    """Значение константы static final класса cls: строка (склейка литералов и других констант) или целое число."""
    path = JAVA_DIR.joinpath(*PACKAGE.split("."), cls + ".java")
    if path not in sources or depth > 5:
        return None
    code = strip_java(sources[path], keep_strings=True)
    m = re.search(r"\bstatic\s+final\s+[\w.<>\[\]]+\s+" + re.escape(name) + r"\s*=", code)
    if not m:
        return None
    # Выражение — до «;» вне строковых литералов (в JavaScript внутри строк свои «;»)
    i, quote = m.end(), None
    while i < len(code):
        c = code[i]
        if quote:
            if c == "\\":
                i += 1
            elif c == quote:
                quote = None
        elif c in "\"'":
            quote = c
        elif c == ";":
            break
        i += 1
    expr = code[m.end():i].strip()
    if re.fullmatch(r"\d[\d_]*[lL]?(\s*\*\s*\d[\d_]*[lL]?)*", expr):
        value = 1
        for part in expr.split("*"):
            value *= int(part.strip().rstrip("lL").replace("_", ""))
        return value
    parts = []
    for literal, ident in re.findall(r'"((?:[^"\\]|\\.)*)"|\b([A-Z][A-Z0-9_]*)\b', expr):
        if ident:
            value = java_const(sources, cls, ident, depth + 1)
            if not isinstance(value, str):
                return None
            parts.append(value)
        else:
            parts.append(_java_unescape(literal))
    return "".join(parts) if parts else None


def js_const(code: str, name: str):
    """Значение const из ES-модуля: строка в кавычках, целое выражение a * b * c или литерал регулярного выражения."""
    m = re.search(r"\bconst\s+" + re.escape(name) + r"\s*=\s*(.+?);\s*(?://.*)?$", code, re.M)
    if not m:
        return None
    expr = m.group(1).strip()
    s = re.fullmatch(r"'([^'\\]*)'|\"([^\"\\]*)\"", expr)
    if s:
        return s.group(1) if s.group(1) is not None else s.group(2)
    if re.fullmatch(r"\d[\d_]*(\s*\*\s*\d[\d_]*)*", expr):
        value = 1
        for part in expr.split("*"):
            value *= int(part.strip().replace("_", ""))
        return value
    r = re.fullmatch(r"/(.+)/([a-z]*)", expr)
    if r:
        return ("regex", r.group(1), r.group(2))
    return None


def csp_directives(html: str) -> dict[str, list[str]]:
    m = re.search(r'http-equiv="Content-Security-Policy"\s+content="([^"]+)"', html)
    if not m:
        return {}
    out: dict[str, list[str]] = {}
    for part in m.group(1).split(";"):
        tokens = part.split()
        if tokens:
            out[tokens[0]] = tokens[1:]
    return out


def check_contract(rep: Report, sources: dict[pathlib.Path, str]) -> None:
    """Сверка двух сторон моста: что вызывает оболочка — есть на странице, что ждёт страница — делает оболочка."""
    if not rep.check(BRIDGE_JS.exists() and APP_JS.exists(),
                     f"контракт: нет {rel(BRIDGE_JS)} или {rel(APP_JS)} — сверить веб-сторону моста нельзя", warn=True):
        return
    bridge = BRIDGE_JS.read_text(encoding="utf-8")
    app = APP_JS.read_text(encoding="utf-8")
    web = bridge + "\n" + app
    where = f"контракт ({rel(BRIDGE_JS)})"

    # Адрес страницы и одноразовой выдачи файла
    origin = java_const(sources, "AppAssetServer", "ORIGIN")
    rep.check(origin == "https://appassets.androidplatform.net", f"контракт: AppAssetServer.ORIGIN — {origin!r}")
    rep.check(js_const(bridge, "SHELL_ORIGIN") == origin,
              f"{where}: SHELL_ORIGIN {js_const(bridge, 'SHELL_ORIGIN')!r} ≠ адрес оболочки {origin!r}")
    prefix = java_const(sources, "AppAssetServer", "SHARED_PREFIX")
    rep.check(js_const(bridge, "SHARED_PATH") == prefix,
              f"{where}: SHARED_PATH {js_const(bridge, 'SHARED_PATH')!r} ≠ AppAssetServer.SHARED_PREFIX {prefix!r}")

    # Идентификатор файла: оболочка выдаёт 32 шестнадцатеричных знака, веб-часть проверяет id своим шаблоном
    id_re = js_const(bridge, "ID_RE")
    sample_id = "0123456789abcdef" * 2
    if rep.check(isinstance(id_re, tuple), f"{where}: не найден шаблон ID_RE для проверки id файла", warn=True):
        try:
            accepted = re.search(id_re[1], sample_id) is not None
        except re.error:
            accepted = None
        rep.check(accepted is True, f"{where}: шаблон ID_RE /{id_re[1]}/ не принимает id оболочки (32 знака 0-9a-f)")
    native_id = re.search(r'SHARED_ID\s*=\s*Pattern\.compile\("([^"]+)"\)',
                          strip_java(sources.get(JAVA_DIR.joinpath(*PACKAGE.split("."), "AppAssetServer.java"), ""),
                                     keep_strings=True))
    rep.check(native_id is not None and re.fullmatch(native_id.group(1), sample_id) is not None,
              "контракт: AppAssetServer.SHARED_ID принимает id из SharedFileStore (32 знака 0-9a-f)")

    # Предел размера: один и тот же с двух сторон
    native_max = java_const(sources, "IncomingFiles", "MAX_BYTES")
    web_max = js_const(bridge, "MAX_FILE_BYTES")
    rep.check(isinstance(native_max, int) and native_max == web_max,
              f"контракт: предел размера файла — оболочка {native_max}, веб-часть {web_max}")

    # Поле выбора файла: каждое значение accept оболочка переводит в тип для ACTION_OPEN_DOCUMENT
    accept = js_const(bridge, "FILE_ACCEPT")
    tokens = [t.strip().lower() for t in accept.split(",")] if isinstance(accept, str) else []
    rep.check(bool(tokens), f"{where}: не найден FILE_ACCEPT")
    unknown = [t for t in tokens if t not in (".pdf", ".csv") and "/" not in t]
    rep.check(not unknown, f"{where}: значения accept, которые IncomingFiles.pickerTypes не переводит в тип: {unknown}")
    mimes = {t for t in tokens if "/" in t}
    rep.check({"application/pdf", "text/csv"} <= mimes | ({"application/pdf"} if ".pdf" in tokens else set())
              | ({"text/csv"} if ".csv" in tokens else set()),
              f"{where}: accept должен разрешать PDF и CSV: {tokens}")

    # Методы FinNative, которые вызывает страница, — ровно методы моста
    called = set(re.findall(r"\bn\.(\w+)\s*\(", bridge))
    if rep.check(bool(called), f"{where}: не удалось определить вызовы FinNative (ожидались n.platform() и т. п.)", warn=True):
        rep.check(called <= BRIDGE_METHODS, f"{where}: страница вызывает методы, которых нет в мосте: {sorted(called - BRIDGE_METHODS)}")
        rep.check(BRIDGE_METHODS <= called, f"{where}: методы моста, которые страница не вызывает: {sorted(BRIDGE_METHODS - called)}",
                  warn=True)
    direct = set(re.findall(r"\bFinNative\.(\w+)", app)) - BRIDGE_METHODS
    rep.check(not direct, f"контракт ({rel(APP_JS)}): прямые вызовы FinNative вне моста: {sorted(direct)}")

    # Функции FinApp, которые вызывает оболочка (JavaScript в MainActivity.java), должна поставить страница
    main_activity = JAVA_DIR.joinpath(*PACKAGE.split("."), "MainActivity.java")
    js_names = re.findall(r"\bstatic\s+final\s+String\s+(JS_\w+)\s*=", strip_java(sources.get(main_activity, "")))
    shell_js = "".join(java_const(sources, "MainActivity", n) or "" for n in js_names)
    hooks = set(re.findall(r"\ba\.(on\w+)\s*\(", shell_js))
    rep.check({"onSharedFile", "onBack", "onSharedFileError"} <= hooks,
              f"контракт: оболочка вызывает FinApp.onSharedFile, onBack и onSharedFileError — найдено {sorted(hooks)}")
    defined = set(re.findall(r"\.(on[A-Z]\w*)\s*=(?!=)", web))
    for hook in sorted(hooks):
        rep.check(hook in defined, f"контракт: страница не ставит window.FinApp.{hook} — вызов оболочки не дойдёт")
    if "__finSharedQueue" in shell_js:
        rep.check("__finSharedQueue" in web,
                  "контракт: страница не разбирает очередь window.__finSharedQueue (файл, пришедший до запуска "
                  "интерфейса, дождётся только повторной доставки оболочки)", warn=True)

    # Интерфейс действительно подключает мост: без этого «Поделиться» и «Запросить выписку» на телефоне не работают
    rep.check(re.search(r"\binstallBridge\s*\(", app) is not None,
              f"контракт ({rel(APP_JS)}): интерфейс не вызывает installBridge() — файлы из «Поделиться» не дойдут до импорта")
    rep.check(re.search(r"\bopenBankApps\s*\(", app) is not None,
              f"контракт ({rel(APP_JS)}): «Запросить выписку» не вызывает openBankApps()")

    # Коды ошибок приёма файла: страница показывает отдельный текст хотя бы для слишком большого файла
    codes = {java_const(sources, "IncomingFiles", n) for n in
             re.findall(r"\bstatic\s+final\s+String\s+(ERROR_\w+)\s*=",
                        strip_java(sources.get(JAVA_DIR.joinpath(*PACKAGE.split("."), "IncomingFiles.java"), "")))}
    rep.check(codes == {"too_large", "not_supported", "read_failed", "empty"},
              f"контракт: коды ошибок IncomingFiles — {sorted(c for c in codes if c)}")
    handler = re.search(r"\.onSharedFileError\s*=\s*(?:function\s*)?\([^)]*\)\s*(?:=>)?\s*\{(.*?)\n\s*\};", app, re.S)
    rep.check(handler is not None and "too_large" in handler.group(1),
              f"контракт ({rel(APP_JS)}): FinApp.onSharedFileError не различает код too_large", warn=True)

    # CSP собранной страницы разрешает запрос к оболочке и воркер разбора PDF
    if rep.check(WEB_INDEX.exists(), f"контракт: нет {rel(WEB_INDEX)} — соберите веб-часть (npm run build)", warn=True):
        csp = csp_directives(WEB_INDEX.read_text(encoding="utf-8", errors="replace"))
        if rep.check(bool(csp), f"контракт: в {rel(WEB_INDEX)} нет политики CSP"):
            connect = csp.get("connect-src", csp.get("default-src", []))
            rep.check("'self'" in connect or origin in connect,
                      f"контракт: CSP connect-src {connect} не разрешает запрос к {origin}{prefix}<id>")
            workers = csp.get("worker-src", csp.get("script-src", []))
            rep.check("blob:" in workers, f"контракт: CSP worker-src {workers} не разрешает воркер pdf.js (blob:)", warn=True)


# ----------------------------------------------------------------------------------------------
# Gradle, обёртка, ключ
# ----------------------------------------------------------------------------------------------

def sha256(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_properties(path: pathlib.Path) -> dict[str, str]:
    props = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith(("#", "!")) or "=" not in line:
            continue
        key, value = line.split("=", 1)
        props[key.strip()] = value.strip().replace("\\:", ":").replace("\\\\", "\\")
    return props


def check_gradle(rep: Report, strict: bool) -> None:
    root_build = (ANDROID / "build.gradle").read_text(encoding="utf-8")
    app_build = (APP / "build.gradle").read_text(encoding="utf-8")
    settings = (ANDROID / "settings.gradle").read_text(encoding="utf-8")
    props = read_properties(ANDROID / "gradle.properties")
    rep.check(re.search(r"id\s+'com\.android\.application'\s+version\s+'8\.5\.\d+'", root_build) is not None,
              "android/build.gradle: Android Gradle Plugin 8.5.x")
    for pattern, msg in [
        (r"namespace\s*=\s*'ru\.kaizen\.fincalendar'", "namespace ru.kaizen.fincalendar"),
        (r"applicationId\s*=\s*'ru\.kaizen\.fincalendar'", "applicationId ru.kaizen.fincalendar"),
        (r"compileSdk\s*=\s*34\b", "compileSdk 34"),
        (r"minSdk\s*=\s*26\b", "minSdk 26"),
        (r"targetSdk\s*=\s*34\b", "targetSdk 34"),
        (r"versionName\s*=\s*'3\.0\.0'", "versionName 3.0.0"),
        (r"versionCode\s*=\s*30000\b", "versionCode 30000"),
        (r"buildToolsVersion\s*=\s*'34\.0\.0'", "build-tools 34.0.0"),
        (r"JavaVersion\.VERSION_17", "Java 17"),
        (r"minifyEnabled\s*=\s*true", "R8 в release"),
        (r"addGeneratedSourceDirectory", "копия app/index.html в assets задачей сборки"),
        (r"app/index\.html", "источник веб-части — app/index.html"),
        (r"keystore/fincalendar-demo\.p12", "подпись демо-ключом"),
        (r"FINCAL_RELEASE_KEYSTORE", "продакшен-подпись через переменные окружения"),
    ]:
        rep.check(re.search(pattern, app_build) is not None, f"android/app/build.gradle: {msg}")
    deps = re.findall(r"^\s*(implementation|api|compileOnly|runtimeOnly|annotationProcessor|kapt|ksp)\b", app_build, re.M)
    rep.check(not deps, f"android/app/build.gradle: сторонних зависимостей быть не должно: {deps}")
    repos = set(re.findall(r"\b(google|mavenCentral|gradlePluginPortal|jcenter|mavenLocal|maven)\s*[({]", settings + root_build + app_build))
    rep.check(repos <= {"google", "mavenCentral", "gradlePluginPortal"}, f"Gradle: лишние репозитории: {sorted(repos)}")
    rep.check("FAIL_ON_PROJECT_REPOS" in settings, "android/settings.gradle: модули не добавляют свои репозитории")
    rep.check(props.get("android.useAndroidX") == "false", "android/gradle.properties: AndroidX не используется")

    proguard = (APP / "proguard-rules.pro").read_text(encoding="utf-8")
    rep.check("ru.kaizen.fincalendar.NativeBridge" in proguard and "@android.webkit.JavascriptInterface" in proguard,
              "proguard-rules.pro: R8 сохраняет методы моста")

    wrapper_props = ANDROID / "gradle" / "wrapper" / "gradle-wrapper.properties"
    wrapper_jar = ANDROID / "gradle" / "wrapper" / "gradle-wrapper.jar"
    if not wrapper_props.exists():
        rep.check(False, "android/gradle/wrapper: обёртки Gradle нет — создайте командой "
                         "python tools/android/setup_toolchain.py (сборка в CI использует обёртку)", warn=not strict)
        return
    wp = read_properties(wrapper_props)
    rep.check(wp.get("distributionUrl") == f"https://services.gradle.org/distributions/gradle-{GRADLE_VERSION}-bin.zip",
              f"gradle-wrapper.properties: distributionUrl должен вести на gradle-{GRADLE_VERSION}-bin.zip (services.gradle.org)")
    rep.check(wp.get("distributionSha256Sum") == GRADLE_DIST_SHA256,
              "gradle-wrapper.properties: distributionSha256Sum должен совпадать с опубликованной суммой Gradle 8.7")
    rep.check(wp.get("validateDistributionUrl", "true") == "true", "gradle-wrapper.properties: validateDistributionUrl=true")
    rep.check(wrapper_jar.exists() and sha256(wrapper_jar) == GRADLE_WRAPPER_JAR_SHA256,
              "gradle-wrapper.jar: контрольная сумма не совпадает с официальной gradle-8.7-wrapper.jar")
    rep.check((ANDROID / "gradlew").exists() and (ANDROID / "gradlew.bat").exists(), "android/: нет gradlew и gradlew.bat")
    if (ANDROID / "gradlew").exists():
        rep.check(b"\r\n" not in (ANDROID / "gradlew").read_bytes(), "android/gradlew: переводы строк должны быть LF")


def find_keytool() -> str | None:
    candidates = []
    for env in ("JAVA_HOME",):
        if os.environ.get(env):
            candidates.append(pathlib.Path(os.environ[env]) / "bin" / ("keytool.exe" if os.name == "nt" else "keytool"))
    candidates.append(pathlib.Path.home() / ".jdks" / "temurin-17" / "bin" / ("keytool.exe" if os.name == "nt" else "keytool"))
    for c in candidates:
        if c.exists():
            return str(c)
    return shutil.which("keytool")


def demo_key_digests(path: pathlib.Path | None = None) -> tuple[str, str]:
    """Из fincalendar-demo.cert-sha256.txt: (SHA-256 сертификата, SHA-256 файла .p12) — по 64 строчных
    шестнадцатеричных знака; пустая строка, если значения нет."""
    path = path or KEYSTORE_FP
    if not path.exists():
        return "", ""
    text = path.read_text(encoding="utf-8")
    cert = re.search(r"SHA-256 сертификата:\s*((?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2})\b", text)
    file = re.search(r"SHA-256 файла fincalendar-demo\.p12:\s*([0-9A-Fa-f]{64})\b", text)
    return (cert.group(1).replace(":", "").lower() if cert else "", file.group(1).lower() if file else "")


def check_keystore(rep: Report) -> None:
    if not rep.check(KEYSTORE.exists() and KEYSTORE.stat().st_size > 1000, f"{rel(KEYSTORE)}: нет демо-ключа подписи"):
        return
    legacy = KEYSTORE.with_name("fincalendar-demo.sha256")
    rep.check(not legacy.exists(), f"{rel(legacy)}: файл в формате sha256sum с отпечатком сертификата сбивает сверку "
                                   f"(sha256sum -c даёт FAILED) — отпечаток хранится в {rel(KEYSTORE_FP)}")
    fp_text, file_sum = demo_key_digests()
    if not rep.check(len(fp_text) == 64, f"{rel(KEYSTORE_FP)}: нет строки «SHA-256 сертификата: XX:XX:…»"):
        return
    rep.check(file_sum == sha256(KEYSTORE),
              f"{rel(KEYSTORE_FP)}: SHA-256 файла {KEYSTORE.name} {file_sum or 'не указан'} не совпадает с файлом ({sha256(KEYSTORE)})")
    rep.check(fp_text != sha256(KEYSTORE), f"{rel(KEYSTORE_FP)}: отпечаток сертификата не может совпадать с суммой файла")
    keytool = find_keytool()
    if not keytool:
        rep.warn("keytool не найден: отпечаток демо-ключа не сверялся (нужен JDK 17)")
        return
    r = subprocess.run([keytool, "-list", "-v", "-keystore", str(KEYSTORE), "-storetype", "PKCS12",
                        "-storepass", "fincalendar-demo", "-alias", "fincalendar-demo"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    m = re.search(r"SHA256:\s*([0-9A-Fa-f:]{95})", r.stdout)
    got = m.group(1).replace(":", "").lower() if m else ""
    rep.check(r.returncode == 0 and got == fp_text,
              f"{rel(KEYSTORE)}: отпечаток сертификата {got or 'не прочитан'} не совпадает с {rel(KEYSTORE_FP)}")


# ----------------------------------------------------------------------------------------------
# GitHub Actions: небольшой разбор YAML (только то, что встречается в конвейерах)
# ----------------------------------------------------------------------------------------------

class YamlError(ValueError):
    pass


def _strip_comment(line: str) -> str:
    quote = None
    for i, c in enumerate(line):
        if quote:
            if c == quote:
                quote = None
        elif c in "\"'":
            quote = c
        elif c == "#" and (i == 0 or line[i - 1] in " \t"):
            return line[:i].rstrip()
    return line.rstrip()


def _scalar(text: str):
    text = text.strip()
    if text.startswith("[") and text.endswith("]"):
        inner = text[1:-1].strip()
        return [_scalar(x) for x in inner.split(",")] if inner else []
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        return text[1:-1]
    if text in ("{}", "[]"):
        return {} if text == "{}" else []
    return text


def _split_key(text: str):
    quote = None
    for i, c in enumerate(text):
        if quote:
            if c == quote:
                quote = None
        elif c in "\"'":
            quote = c
        elif c == ":" and (i + 1 == len(text) or text[i + 1] == " "):
            return _scalar(text[:i]), text[i + 1:].strip()
    return None


class MiniYaml:
    def __init__(self, text: str) -> None:
        if "\t" in text:
            raise YamlError("табуляция в YAML запрещена")
        self.lines = text.splitlines()
        self.i = 0

    @staticmethod
    def indent(line: str) -> int:
        return len(line) - len(line.lstrip(" "))

    def _next(self):
        while self.i < len(self.lines):
            content = _strip_comment(self.lines[self.i])
            if content.strip():
                return self.indent(self.lines[self.i]), content.strip()
            self.i += 1
        return None

    def parse(self):
        nxt = self._next()
        if nxt is None:
            return None
        value = self._block(nxt[0])
        if self._next() is not None:
            raise YamlError(f"строка {self.i + 1}: неожиданный отступ")
        return value

    def _block(self, indent: int):
        nxt = self._next()
        if nxt is None:
            return None
        if nxt[1].startswith("- ") or nxt[1] == "-":
            return self._sequence(indent)
        return self._mapping(indent)

    def _value_after_key(self, rest: str, indent: int):
        if rest in ("|", "|-", "|+", ">", ">-", ">+"):
            return self._block_scalar(indent, folded=rest.startswith(">"))
        if rest:
            return _scalar(rest)
        self.i += 1
        nxt = self._next()
        if nxt is None:
            return None
        if nxt[0] > indent:
            return self._block(nxt[0])
        if nxt[0] == indent and (nxt[1].startswith("- ") or nxt[1] == "-"):
            return self._sequence(indent)
        return None

    def _mapping(self, indent: int, first: tuple | None = None):
        result: dict = {}
        if first is not None:
            key, rest = first
            result[key] = self._value_after_key(rest, indent)
            if rest and not rest.startswith(("|", ">")):
                self.i += 1
        while True:
            nxt = self._next()
            if nxt is None or nxt[0] < indent:
                return result
            if nxt[0] > indent:
                raise YamlError(f"строка {self.i + 1}: лишний отступ")
            if nxt[1].startswith("- "):
                return result
            pair = _split_key(nxt[1])
            if pair is None:
                raise YamlError(f"строка {self.i + 1}: ожидалось «ключ: значение»")
            key, rest = pair
            if key in result:
                raise YamlError(f"строка {self.i + 1}: повтор ключа {key}")
            result[key] = self._value_after_key(rest, indent)
            if rest and not rest.startswith(("|", ">")):
                self.i += 1

    def _sequence(self, indent: int):
        result = []
        while True:
            nxt = self._next()
            if nxt is None or nxt[0] < indent or not (nxt[1].startswith("- ") or nxt[1] == "-"):
                if nxt is not None and nxt[0] > indent:
                    raise YamlError(f"строка {self.i + 1}: лишний отступ в списке")
                return result
            if nxt[0] > indent:
                raise YamlError(f"строка {self.i + 1}: лишний отступ в списке")
            item = nxt[1][1:].strip()
            if not item:
                self.i += 1
                inner = self._next()
                result.append(self._block(inner[0]) if inner and inner[0] > indent else None)
                continue
            pair = _split_key(item) if not item.startswith(("\"", "'", "[")) else None
            if pair is not None:
                result.append(self._mapping(indent + 2, first=pair))
            else:
                result.append(_scalar(item))
                self.i += 1

    def _block_scalar(self, indent: int, folded: bool) -> str:
        self.i += 1
        lines = []
        block_indent = None
        while self.i < len(self.lines):
            line = self.lines[self.i]
            if line.strip():
                ind = self.indent(line)
                if ind <= indent:
                    break
                block_indent = ind if block_indent is None else block_indent
                if ind < block_indent:
                    raise YamlError(f"строка {self.i + 1}: отступ блока меньше первой строки")
                lines.append(line[block_indent:])
            else:
                lines.append("")
            self.i += 1
        while lines and not lines[-1]:
            lines.pop()
        return (" " if folded else "\n").join(lines) + "\n"


def check_workflow(rep: Report, strict: bool) -> None:
    if not rep.check(WORKFLOW.exists(), f"{rel(WORKFLOW)}: нет конвейера сборки APK", warn=not strict):
        return
    text = WORKFLOW.read_text(encoding="utf-8")
    try:
        doc = MiniYaml(text).parse()
    except YamlError as e:
        rep.error(f"{rel(WORKFLOW)}: YAML не разбирается: {e}")
        return
    if not rep.check(isinstance(doc, dict), f"{rel(WORKFLOW)}: ожидался словарь верхнего уровня"):
        return
    on = doc.get("on") or {}
    rep.check(isinstance(on, dict) and {"push", "pull_request", "workflow_dispatch"} <= set(on),
              f"{rel(WORKFLOW)}: запуск на push, pull_request и вручную")
    push = on.get("push") if isinstance(on, dict) else None
    tags = push.get("tags", []) if isinstance(push, dict) else []
    rep.check("v*" in tags, f"{rel(WORKFLOW)}: релиз по тегу v*")
    rep.check((doc.get("permissions") or {}).get("contents") == "read", f"{rel(WORKFLOW)}: права по умолчанию — contents: read")
    jobs = doc.get("jobs") or {}
    apk = jobs.get("apk") or {}
    release = jobs.get("release") or {}
    rep.check(bool(apk.get("steps")), f"{rel(WORKFLOW)}: нет задания apk со шагами")
    uses = [s.get("uses") for job in jobs.values() for s in (job.get("steps") or []) if isinstance(s, dict) and s.get("uses")]
    rep.check(bool(uses), f"{rel(WORKFLOW)}: не найдено ни одного шага uses:")
    # Тег можно передвинуть, хеш коммита — нет: действия закреплены 40-значным хешем, версия — в комментарии
    for u in uses:
        rep.check(re.fullmatch(r"[\w.-]+/[\w./-]+@[0-9a-f]{40}", u) is not None,
                  f"{rel(WORKFLOW)}: действие {u} должно быть закреплено полным хешем коммита (@<40 знаков>), а не тегом")
    raw_uses = [line.strip() for line in text.splitlines() if re.match(r"\s*(-\s+)?uses:", line)]
    rep.check(len(raw_uses) == len(uses), f"{rel(WORKFLOW)}: строк uses: {len(raw_uses)}, шагов с uses: {len(uses)}")
    for line in raw_uses:
        rep.check(re.search(r"@[0-9a-f]{40}\s+#\s+v\d+\.\d+\.\d+\s*$", line) is not None,
                  f"{rel(WORKFLOW)}: у «{line}» после хеша нужен комментарий с версией: # vX.Y.Z")
    pins: dict[str, set[str]] = {}
    for u in uses:
        name, _, ref = u.partition("@")
        pins.setdefault(name, set()).add(ref)
    rep.check(all(len(refs) == 1 for refs in pins.values()),
              f"{rel(WORKFLOW)}: одно действие закреплено разными хешами: {sorted(n for n, r in pins.items() if len(r) > 1)}")
    for needed in ("actions/checkout@", "actions/setup-java@", "actions/upload-artifact@"):
        rep.check(any(u.startswith(needed) for u in uses), f"{rel(WORKFLOW)}: нет шага {needed.rstrip('@')}")
    runs = "\n".join(s.get("run", "") for job in jobs.values() for s in (job.get("steps") or []) if isinstance(s, dict))
    rep.check("tools/android/build_apk.py" in runs, f"{rel(WORKFLOW)}: APK собирается командой tools/android/build_apk.py")
    rep.check("tools/android/check_shell.py" in runs, f"{rel(WORKFLOW)}: статическая проверка оболочки")
    rep.check("tools/android/check_shell_selftest.py" in runs,
              f"{rel(WORKFLOW)}: самопроверка статической проверки на испорченных копиях (check_shell_selftest.py)")
    rep.check(re.search(r"(^|[\s;|&(])(curl|wget)\s", runs) is None, f"{rel(WORKFLOW)}: curl и wget не используются")
    rep.check(release.get("needs") == "apk" and "refs/tags/v" in str(release.get("if", "")),
              f"{rel(WORKFLOW)}: релиз — только по тегу v* и после задания apk")
    rep.check((release.get("permissions") or {}).get("contents") == "write",
              f"{rel(WORKFLOW)}: релизу нужны права contents: write (и только ему)")
    rep.check((apk.get("permissions") or {}).get("contents", "read") == "read", f"{rel(WORKFLOW)}: сборке хватает contents: read")


# ----------------------------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description="Статическая проверка Android-оболочки Финкалендаря (без SDK и сети).")
    parser.add_argument("--manifest-xml", type=pathlib.Path, help="проверить итоговый manifest из сборки (merged)")
    parser.add_argument("--release", action="store_true", help="для --manifest-xml: manifest release-сборки")
    parser.add_argument("--strict", action="store_true", help="предупреждения считать ошибками")
    parser.add_argument("--quiet", action="store_true", help="печатать только замечания и итог")
    args = parser.parse_args()

    rep = Report()
    if args.manifest_xml:
        try:
            tree = ET.parse(args.manifest_xml)
        except (OSError, ET.ParseError) as e:
            print(f"не удалось прочитать {args.manifest_xml}: {e}")
            return 1
        check_manifest(rep, tree, rel(args.manifest_xml), merged=True, release=args.release)
    else:
        docs = check_xml(rep)
        if MANIFEST in docs:
            check_manifest(rep, docs[MANIFEST], rel(MANIFEST))
        else:
            rep.error(f"{rel(MANIFEST)}: нет manifest")
        check_backup_rules(rep, docs)
        sources = check_java(rep)
        check_contract(rep, sources)
        check_resources(rep, docs, sources)
        check_strings(rep, docs)
        check_gradle(rep, args.strict)
        check_keystore(rep)
        check_workflow(rep, args.strict)

    if args.strict:
        rep.errors.extend(rep.warnings)
        rep.warnings = []
    for w in rep.warnings:
        print(f"  предупреждение: {w}")
    for e in rep.errors:
        print(f"  ошибка: {e}")
    print(f"Проверок пройдено: {rep.passed}, предупреждений: {len(rep.warnings)}, ошибок: {len(rep.errors)}")
    return 1 if rep.errors else 0


if __name__ == "__main__":
    sys.exit(main())
