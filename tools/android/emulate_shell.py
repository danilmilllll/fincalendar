#!/usr/bin/env python3
"""Проверка веб-части в условиях Android-оболочки — в Google Chrome на компьютере, без телефона и эмулятора.

Скрипт повторяет то, что делает оболочка (android/, docs/tech/contracts.md, раздел 5), и прогоняет сценарии моста
тем же JavaScript, который выполняет MainActivity (строки JS_* берутся из MainActivity.java):

  запуск         страница открывается с https://appassets.androidplatform.net/index.html; объект window.FinNative
                 есть до загрузки страницы (как после addJavascriptInterface); страница ставит FinApp.onSharedFile,
                 FinApp.onBack и FinApp.onSharedFileError и не подключает установку как PWA
  выписка        «Запросить выписку» → согласие → FinNative.openBankApps() (системный выбор приложения банка),
                 затем кнопка «Открыть приложение банка» ещё раз
  поделиться     файл из «Поделиться»: JS_DELIVER_HEAD + метаданные + JS_DELIVER_TAIL → страница один раз забирает
                 байты по адресу /__shared__/<id> → отчёт о разборе; в тексте страницы и в localStorage нет
                 персональных данных из выписки и фамилии из имени файла
  назад          JS_BACK: открыт лист — true; главный экран «Календарь» — false (оболочка закроет экран)
  ошибки         JS_SHARE_ERROR_HEAD с каждым кодом IncomingFiles (too_large, not_supported, read_failed, empty):
                 страница показывает ошибку сама, системное сообщение оболочки не нужно
  выбор файла    <input type="file">: accept совпадает с FILE_ACCEPT (app/src/bridge.js), выбор одного файла;
                 выбранный CSV разбирается до отчёта
  первый запуск  файл пришёл вместе с первым запуском: доставка сразу после загрузки страницы (onPageFinished),
                 на экране приветствие; «Назад» закрывает его, открывается согласие, затем отчёт
                 (CSV в windows-1251: оболочка не указывает кодировку в ответе)
  очередь        метаданные легли в window.__finSharedQueue раньше, чем страница поставила FinApp.onSharedFile
                 (JS_DELIVER вернул 'queued'): страница разбирает очередь сама, JS_DRAIN после этого — 'empty'

Как оболочка, скрипт отдаёт только index.html и одноразовые файлы /__shared__/<id>; другой путь своего адреса
получает 404 (в assets его нет), чужой адрес — 403 (у приложения нет разрешения INTERNET). Всё это попадает в отчёт.

  python tools/android/emulate_shell.py                        # веб-часть — app/index.html
  python tools/android/emulate_shell.py --apk                  # веб-часть из release/Finkalendar-3.0.0.apk
  python tools/android/emulate_shell.py --share выписка.pdf --shots папка-для-снимков

Чего скрипт не проверяет: системный WebView конкретного телефона, Java-код оболочки (его проверяют check_shell.py
и build_apk.py), «Поделиться» из настоящих приложений банков. Нужны Python-пакет playwright и Google Chrome.
Код выхода: 0 — замечаний нет, 1 — есть.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import re
import secrets
import sys
import time
import zipfile
from urllib.parse import urlsplit

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import check_shell  # noqa: E402 — разбор констант Java и веб-части общий со статической проверкой

ROOT = HERE.parents[1]
WEB_APP = ROOT / "app" / "index.html"
APK = ROOT / "release" / "Finkalendar-3.0.0.apk"
SAMPLES = ROOT / "app" / "samples" / "statements"
GRADLE_APP = ROOT / "android" / "app" / "build.gradle"
HOST = "appassets.androidplatform.net"
ORIGIN = "https://" + HOST
START_URL = ORIGIN + "/index.html"
SHARED_PREFIX = "/__shared__/"
SHARED_ID = re.compile(r"[0-9a-f]{32}")
WAIT_MS = 30_000
# Файлы по умолчанию — синтетические выписки с эталонами (персональные данные в них вымышленные)
SHARE_PDF = SAMPLES / "story-other-bank.pdf"
PICK_CSV = SAMPLES / "story-other-bank.csv"
FIRST_RUN_CSV = SAMPLES / "export-cp1251.csv"
READY = ("() => !!window.__fc && !window.__fc.ui.loading && "
         "document.getElementById('scroll').getAttribute('aria-busy') === 'false'")
# Пропуск приветствия — как в qa/tools/app_flows.py; сценарий «первый запуск» идёт без него
ONBOARDED = ("try { if (!localStorage.getItem('fc.settings')) localStorage.setItem('fc.settings', "
             "JSON.stringify({ mode: 'demo', onboarded: true })); } catch (e) {}")
NATIVE_STUB = """
window.__finNativeCalls = [];
window.FinNative = {
  platform: function () { window.__finNativeCalls.push('platform'); return 'android'; },
  version: function () { window.__finNativeCalls.push('version'); return %s; },
  openBankApps: function () { window.__finNativeCalls.push('openBankApps'); return true; }
};
document.addEventListener('securitypolicyviolation', function (e) {
  (window.__cspViolations = window.__cspViolations || []).push(e.violatedDirective + ' ' + (e.blockedURI || ''));
});
"""


def rel(path: pathlib.Path) -> str:
    try:
        return path.resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return str(path)


class Report:
    def __init__(self) -> None:
        self.passed = 0
        self.problems: list[str] = []

    def section(self, title: str) -> None:
        print(f"\n{title}", flush=True)

    def ok(self, cond: bool, message: str, detail: object = "") -> bool:
        tail = f" — {detail}" if detail not in ("", None) and not cond else ""
        print(f"  [{'ok' if cond else '!!'}] {message}{tail}", flush=True)
        if cond:
            self.passed += 1
        else:
            self.problems.append(message + tail)
        return bool(cond)


class Shell:
    """Оболочка: отдаёт страницу и одноразовые файлы, остальное отклоняет и записывает."""

    def __init__(self, html: bytes) -> None:
        self.html = html
        self.files: dict[str, tuple[bytes, str]] = {}
        self.fetched: dict[str, int] = {}
        self.repeated: list[str] = []
        self.missing: list[str] = []
        self.foreign: list[str] = []
        self.browser_only: list[str] = []

    def put(self, data: bytes, mime: str) -> str:
        """SharedFileStore.put: 128 случайных бит, 32 шестнадцатеричных знака."""
        file_id = secrets.token_hex(16)
        self.files[file_id] = (data, mime)
        return file_id

    @staticmethod
    def headers(mime: str) -> dict[str, str]:
        # Как AppAssetServer.response: без кэша, без угадывания типа, без Referer
        return {"Content-Type": mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer"}

    def handle(self, route) -> None:
        request = route.request
        url = request.url
        if url.startswith(("data:", "blob:")):
            route.continue_()
            return
        parts = urlsplit(url)
        if parts.scheme != "https" or parts.netloc != HOST:
            self.foreign.append(url[:160])
            route.fulfill(status=403, body=b"", headers=self.headers("text/plain; charset=utf-8"))
            return
        if request.method != "GET":
            self.missing.append(f"{request.method} {parts.path}")
            route.fulfill(status=405, body=b"", headers=self.headers("text/plain; charset=utf-8"))
            return
        path = parts.path or "/"
        if path in ("/", "/index.html"):
            route.fulfill(status=200, body=self.html, headers=self.headers("text/html; charset=utf-8"))
            return
        if path.startswith(SHARED_PREFIX):
            file_id = path[len(SHARED_PREFIX):]
            item = self.files.pop(file_id, None) if SHARED_ID.fullmatch(file_id) else None
            if item is None:
                self.repeated.append(file_id[:40])
                route.fulfill(status=404, body=b"", headers=self.headers("text/plain; charset=utf-8"))
                return
            self.fetched[file_id] = self.fetched.get(file_id, 0) + 1
            route.fulfill(status=200, body=item[0], headers=self.headers(item[1]))
            return
        if path == "/favicon.ico" and request.resource_type == "other":
            # значок вкладки запрашивает сам Chrome; WebView его не запрашивает
            self.browser_only.append(path)
        else:
            self.missing.append(path)
        route.fulfill(status=404, body=b"", headers=self.headers("text/plain; charset=utf-8"))


class Phone:
    """Один запуск приложения: свой контекст браузера (своё localStorage), страница, консоль."""

    def __init__(self, browser, shell: Shell, js: dict[str, str], stub: str, *, onboarded: bool = True,
                 early: str | None = None) -> None:
        self.js = js
        self.shell = shell
        self.ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True,
                                       has_touch=True, service_workers="block", locale="ru-RU",
                                       timezone_id="Europe/Moscow")
        self.ctx.route("**/*", shell.handle)
        self.ctx.add_init_script(stub)
        if onboarded:
            self.ctx.add_init_script(ONBOARDED)
        if early:
            # оболочка выполнила JS_DELIVER раньше, чем страница поставила FinApp.onSharedFile
            self.ctx.add_init_script("window.__finEarly = " + early + ";")
        self.page = self.ctx.new_page()
        self.errors: list[str] = []
        self.page.on("console", lambda m: self.errors.append(m.text[:300]) if m.type == "error" else None)
        self.page.on("pageerror", lambda e: self.errors.append(str(e)[:300]))

    def start(self) -> None:
        self.page.goto(START_URL, wait_until="load")  # onPageFinished в оболочке

    def ready(self) -> bool:
        try:
            self.page.wait_for_function(READY, timeout=WAIT_MS)
        except Exception:  # noqa: BLE001 — таймаут Playwright: отчёт скажет, что страница не загрузилась
            return False
        self.page.wait_for_timeout(250)
        return True

    def run(self, code: str):
        """evaluateJavascript: выражение выполняется на странице, результат — его значение."""
        return self.page.evaluate("() => " + code)

    def deliver(self, meta: dict):
        return self.run(deliver_code(self.js, meta))

    def back(self):
        return self.run(self.js["JS_BACK"])

    def share_error(self, code: str):
        return self.run(self.js["JS_SHARE_ERROR_HEAD"] + json.dumps(code) + ")")

    def step(self):
        return self.page.evaluate("() => window.__fc ? window.__fc.importStep : undefined")

    def wait_step(self, steps, timeout: int = WAIT_MS):
        try:
            self.page.wait_for_function("(s) => !!window.__fc && s.includes(window.__fc.importStep)",
                                        arg=list(steps), timeout=timeout)
        except Exception:  # noqa: BLE001
            pass
        return self.step()

    def wait_fetched(self, file_id: str, timeout_s: float = 15.0) -> bool:
        deadline = time.monotonic() + timeout_s
        while file_id not in self.shell.fetched and time.monotonic() < deadline:
            self.page.wait_for_timeout(100)
        return file_id in self.shell.fetched

    def click(self, selector: str, wait: int = 400) -> bool:
        loc = self.page.locator(selector).first
        try:
            loc.click(timeout=5000)
        except Exception:  # noqa: BLE001
            return False
        self.page.wait_for_timeout(wait)
        return True

    def title(self) -> str:
        return self.page.evaluate(
            "() => { const h = document.querySelector('#sheet #shTitle'); return h ? h.textContent.trim() : ''; }")

    def calls(self, name: str) -> int:
        return self.page.evaluate("(n) => (window.__finNativeCalls || []).filter((c) => c === n).length", name)

    def close_sheets(self) -> bool:
        """«Назад», пока открыт лист импорта; каждый раз страница должна ответить true."""
        for _ in range(6):
            if self.step() is None:
                return True
            if self.back() is not True:
                return False
            self.page.wait_for_timeout(300)
        return self.step() is None

    def visible_text_and_storage(self) -> str:
        return self.page.evaluate("""() => {
            const out = [document.body.innerText];
            try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); out.push(k, localStorage.getItem(k)); } }
            catch (e) { out.push('localStorage недоступен'); }
            return out.join('\\n');
        }""")

    def shot(self, folder: pathlib.Path | None, name: str) -> None:
        if folder:
            self.page.wait_for_timeout(800)  # лист появляется с анимацией
            self.page.screenshot(path=str(folder / f"shell-{name}-390x844.png"))

    def finish(self, rep: Report, label: str) -> None:
        csp = self.page.evaluate("() => window.__cspViolations || []")
        rep.ok(not self.errors, f"{label}: ни одной ошибки в консоли", "; ".join(self.errors[:3]))
        rep.ok(not csp, f"{label}: ни одного нарушения политики CSP", "; ".join(csp[:3]))
        self.ctx.close()


def deliver_code(js: dict[str, str], meta: dict) -> str:
    """То, что выполняет MainActivity.flushPending: JS_DELIVER_HEAD + meta.toString() + JS_DELIVER_TAIL."""
    return js["JS_DELIVER_HEAD"] + json.dumps(meta, ensure_ascii=False) + js["JS_DELIVER_TAIL"]


def file_mime(data: bytes) -> str:
    """Как IncomingFiles: PDF — по сигнатуре %PDF- в первых 1024 байтах, иначе CSV."""
    return "application/pdf" if b"%PDF-" in data[:1024] else "text/csv"


def truth_pii(path: pathlib.Path) -> tuple[list[str], str | None]:
    """Персональные данные из эталона *.truth.json рядом с файлом и фамилия для имени файла."""
    stem = path.stem
    for name in (f"{stem}.truth.json", f"{stem}-csv.truth.json") if path.suffix.lower() == ".csv" else (f"{stem}.truth.json",):
        candidate = path.with_name(name)
        if candidate.exists():
            try:
                truth = json.loads(candidate.read_text(encoding="utf-8"))
            except ValueError:
                return [], None
            if truth.get("file") not in (None, path.name):
                continue
            values = [p["value"] for p in truth.get("pii", []) if isinstance(p.get("value"), str) and len(p["value"]) >= 6]
            fio = next((p["value"] for p in truth.get("pii", []) if p.get("type") == "fio"), None)
            return values, (fio.split()[0] if fio else None)
    return [], None


def main() -> int:
    parser = argparse.ArgumentParser(description="Веб-часть Финкалендаря в условиях Android-оболочки (Chrome, без телефона).")
    parser.add_argument("--apk", nargs="?", const=str(APK), metavar="APK",
                        help="взять веб-часть из assets/www/index.html готового APK (по умолчанию release/Finkalendar-3.0.0.apk)")
    parser.add_argument("--share", type=pathlib.Path, default=SHARE_PDF,
                        help="файл выписки (PDF или CSV) для сценария «Поделиться»")
    parser.add_argument("--shots", type=pathlib.Path, help="папка для снимков экрана 390×844")
    parser.add_argument("--headed", action="store_true", help="показать окно браузера")
    args = parser.parse_args()
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("нужен пакет playwright: python -m pip install playwright")
        return 1

    rep = Report()
    # Веб-часть: из репозитория или из готового APK
    if args.apk:
        apk = pathlib.Path(args.apk)
        if not apk.exists():
            print(f"нет файла {apk}")
            return 1
        with zipfile.ZipFile(apk) as z:
            if "assets/www/index.html" not in z.namelist():
                print(f"в {apk} нет assets/www/index.html")
                return 1
            html = z.read("assets/www/index.html")
        source = f"{rel(apk)} → assets/www/index.html"
    else:
        html = WEB_APP.read_bytes()
        source = "app/index.html"
    digest = hashlib.sha256(html).hexdigest()
    same = WEB_APP.exists() and digest == hashlib.sha256(WEB_APP.read_bytes()).hexdigest()
    print(f"веб-часть: {source}, {len(html)} байт, SHA-256 {digest}")
    if args.apk:
        rep.ok(same, "веб-часть в APK совпадает с app/index.html", "APK собран из другой версии — пересоберите: npm run android")

    # JavaScript оболочки и константы — из исходников, а не копией
    sources = {p: p.read_text(encoding="utf-8") for p in check_shell.walk(check_shell.JAVA_DIR, "*.java")}
    js = {n: check_shell.java_const(sources, "MainActivity", n)
          for n in ("JS_DELIVER_HEAD", "JS_DELIVER_TAIL", "JS_DRAIN", "JS_BACK", "JS_SHARE_ERROR_HEAD")}
    absent = [n for n, v in js.items() if not isinstance(v, str)]
    if absent:
        print(f"в MainActivity.java нет строк {absent}")
        return 1
    incoming = check_shell.JAVA_DIR.joinpath(*check_shell.PACKAGE.split("."), "IncomingFiles.java")
    error_names = re.findall(r"\bstatic\s+final\s+String\s+(ERROR_\w+)\s*=", check_shell.strip_java(sources.get(incoming, "")))
    error_codes = [check_shell.java_const(sources, "IncomingFiles", n) for n in error_names]
    bridge_js = check_shell.BRIDGE_JS.read_text(encoding="utf-8") if check_shell.BRIDGE_JS.exists() else ""
    file_accept = check_shell.js_const(bridge_js, "FILE_ACCEPT")
    version_m = re.search(r"versionName\s*=\s*'([^']+)'", GRADLE_APP.read_text(encoding="utf-8")) if GRADLE_APP.exists() else None
    stub = NATIVE_STUB % json.dumps(version_m.group(1) if version_m else "3.0.0")
    for path in (args.share, PICK_CSV, FIRST_RUN_CSV):
        if not path.exists():
            print(f"нет файла {path}")
            return 1
    if args.shots:
        args.shots.mkdir(parents=True, exist_ok=True)

    shell = Shell(html)
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=not args.headed)

        # ---------------- запуск ----------------
        rep.section("Запуск: страница с адреса оболочки, window.FinNative до загрузки")
        a = Phone(browser, shell, js, stub)
        a.start()
        rep.ok(a.ready(), "страница загрузилась и показала данные")
        hooks = a.page.evaluate("() => { const f = window.FinApp || {}; "
                                "return ['onSharedFile', 'onBack', 'onSharedFileError'].filter((k) => typeof f[k] === 'function'); }")
        rep.ok(set(hooks) == {"onSharedFile", "onBack", "onSharedFileError"},
               "страница поставила FinApp.onSharedFile, FinApp.onBack и FinApp.onSharedFileError", hooks)
        start_events = a.page.evaluate("() => (window.__fcEvents || []).filter((e) => e.name === 'app_start').map((e) => e.platform)")
        rep.ok(a.calls("platform") >= 1 and start_events == ["android"],
               "страница спросила FinNative.platform(): событие app_start{platform: android}", start_events)
        pwa = a.page.evaluate("() => ({ manifest: !!document.querySelector('link[rel=\"manifest\"]'), "
                              "sw: !!(navigator.serviceWorker && navigator.serviceWorker.controller) })")
        rep.ok(not pwa["manifest"] and not pwa["sw"], "в оболочке не подключаются manifest и Service Worker (установка как PWA — только на ПК)", pwa)
        a.shot(args.shots, "start")

        # ---------------- «Запросить выписку» ----------------
        rep.section("«Запросить выписку»: согласие → системный выбор приложения банка")
        opened = a.click('#seg [data-v="accounts"]') and a.click('#scroll [data-act="import-open"][data-entry="accounts"]')
        rep.ok(opened and a.step() == "consent", "вкладка «Счета» → «Добавить выписку»: сначала согласие на обработку выписки",
               f"шаг {a.step()}")
        a.click('#sheet [data-act="imp-consent"]')
        rep.ok(a.calls("openBankApps") == 1 and a.step() == "get",
               f"согласие → FinNative.openBankApps() один раз, лист «{a.title()}»", f"вызовов {a.calls('openBankApps')}, шаг {a.step()}")
        a.shot(args.shots, "wait")
        a.click('#sheet [data-act="imp-bank"]')
        rep.ok(a.calls("openBankApps") == 2, "кнопка «Открыть приложение банка» ещё раз → снова openBankApps()",
               f"вызовов {a.calls('openBankApps')}")
        rep.ok(a.back() is True and a.close_sheets(), "«Назад» (JS_BACK) закрывает лист импорта: страница отвечает true")

        # ---------------- «Поделиться» ----------------
        rep.section(f"«Поделиться»: {rel(args.share)} → FinApp.onSharedFile → один запрос /__shared__/<id>")
        data = args.share.read_bytes()
        mime = file_mime(data)
        pii, surname = truth_pii(args.share)
        name = f"Выписка_{surname}{args.share.suffix.lower()}" if surname else args.share.name
        file_id = shell.put(data, mime)
        result = a.deliver({"id": file_id, "name": name, "mime": mime, "size": len(data)})
        rep.ok(result == "delivered", "JS_DELIVER: FinApp.onSharedFile на месте — 'delivered'", result)
        step = a.wait_step(["report", "error", "password", "consent"])
        rep.ok(shell.fetched.get(file_id) == 1 and file_id not in shell.files,
               "страница забрала байты один раз по адресу оболочки, файл удалён из памяти", shell.fetched.get(file_id))
        rep.ok(step == "report", f"разбор выписки дошёл до отчёта: «{a.title()}»", f"шаг {step}")
        text = a.visible_text_and_storage()
        leaked = [v for v in pii if v in text] + ([surname] if surname and surname in text else [])
        rep.ok(not leaked, f"в тексте страницы и в localStorage нет персональных данных из выписки "
                           f"({len(pii)} значений по эталону) и фамилии из имени файла", leaked[:3])
        a.shot(args.shots, "share-report")
        rep.ok(a.close_sheets(), "«Назад» закрывает отчёт без добавления выписки")

        # ---------------- «Назад» ----------------
        rep.section("«Назад» без листов: вкладка → «Календарь» → оболочка закрывает экран")
        first = a.back()
        a.page.wait_for_timeout(300)
        view = a.page.evaluate("() => window.__fc.ui.view")
        rep.ok(first is True and view == "month", "с вкладки «Счета» — на «Календарь» (страница отвечает true)", f"{first}, {view}")
        rep.ok(a.back() is False, "на «Календаре» страница отвечает false — оболочка переходит по истории WebView или закрывает экран")

        # ---------------- ошибки приёма файла ----------------
        rep.section("Ошибки приёма файла: JS_SHARE_ERROR_HEAD с кодами IncomingFiles")
        rep.ok(set(error_codes) == {"too_large", "not_supported", "read_failed", "empty"}, f"коды оболочки: {error_codes}")
        for code in error_codes:
            handled = a.share_error(code)
            a.page.wait_for_timeout(300)
            rep.ok(handled == "handled" and a.step() == "error",
                   f"{code}: страница показала ошибку сама — «{a.title()}»", f"{handled}, шаг {a.step()}")
            if code == "too_large":
                a.shot(args.shots, "error")
        rep.ok(a.close_sheets(), "«Назад» закрывает лист ошибки")

        # ---------------- выбор файла ----------------
        rep.section("Выбор файла: <input type=\"file\"> → ACTION_OPEN_DOCUMENT в оболочке")
        a.click('#seg [data-v="accounts"]')
        a.click('#scroll [data-act="import-open"][data-entry="accounts"]')
        chooser = None
        try:
            with a.page.expect_file_chooser(timeout=5000) as info:
                a.page.locator('#sheet [data-act="imp-pick"]').first.click(timeout=5000)
            chooser = info.value
        except Exception as e:  # noqa: BLE001
            rep.ok(False, "кнопка «Выбрать файл» открывает выбор файла", str(e)[:200])
        if chooser is not None:
            accept = chooser.element.get_attribute("accept") or ""
            rep.ok(accept == file_accept, f"accept поля — FILE_ACCEPT из app/src/bridge.js: {accept}", file_accept)
            rep.ok(not chooser.is_multiple(), "выбирается один файл (EXTRA_ALLOW_MULTIPLE = false)")
            chooser.set_files(str(PICK_CSV))
            step = a.wait_step(["report", "error", "consent"])
            rep.ok(step == "report", f"выбранный {PICK_CSV.name} разобран до отчёта", f"шаг {step}, {a.title()}")
            a.close_sheets()
        a.finish(rep, "приложение с данными")

        # ---------------- первый запуск с файлом ----------------
        rep.section(f"Первый запуск с файлом: {rel(FIRST_RUN_CSV)} приходит сразу после загрузки страницы")
        b = Phone(browser, shell, js, stub, onboarded=False)
        b.start()
        data = FIRST_RUN_CSV.read_bytes()
        file_id = shell.put(data, file_mime(data))
        result = b.deliver({"id": file_id, "name": FIRST_RUN_CSV.name, "mime": file_mime(data), "size": len(data)})
        rep.ok(result == "delivered", "JS_DELIVER сразу после onPageFinished — 'delivered'", result)
        b.ready()
        rep.ok(b.wait_fetched(file_id), "страница сразу забрала файл, пока на экране приветствие")
        welcome = b.page.evaluate("() => { const o = document.getElementById('onb'); return !!o && !o.hidden; }")
        rep.ok(welcome and b.step() is None, "приветствие первого запуска не перебивается: файл ждёт", f"{welcome}, шаг {b.step()}")
        skipped = b.back()
        step = b.wait_step(["consent"])
        rep.ok(skipped is True and step == "consent", "«Назад» закрывает приветствие, открывается согласие на обработку выписки",
               f"{skipped}, шаг {step}")
        b.shot(args.shots, "first-run")
        b.click('#sheet [data-act="imp-consent"]')
        step = b.wait_step(["report", "error"])
        rep.ok(step == "report", f"после согласия — отчёт о разборе CSV в windows-1251: «{b.title()}»", f"шаг {step}")
        b.finish(rep, "первый запуск")

        # ---------------- очередь до запуска интерфейса ----------------
        rep.section("Очередь window.__finSharedQueue: файл пришёл раньше, чем страница поставила FinApp.onSharedFile")
        data = PICK_CSV.read_bytes()
        file_id = shell.put(data, file_mime(data))
        early = deliver_code(js, {"id": file_id, "name": PICK_CSV.name, "mime": file_mime(data), "size": len(data)})
        c = Phone(browser, shell, js, stub, early=early)
        c.start()
        c.ready()
        rep.ok(c.page.evaluate("() => window.__finEarly") == "queued", "JS_DELIVER до запуска интерфейса вернул 'queued'")
        fetched = c.wait_fetched(file_id)
        step = c.wait_step(["consent"])
        rep.ok(fetched and shell.fetched.get(file_id) == 1 and step == "consent",
               "страница сама разобрала очередь: файл забран один раз, открыт лист импорта", f"шаг {step}")
        rep.ok(c.run(js["JS_DRAIN"]) == "empty", "повторная доставка оболочки (JS_DRAIN) — 'empty': файл не придёт дважды")
        c.shot(args.shots, "queue")
        c.finish(rep, "очередь")
        browser.close()

    rep.section("Оболочка")
    rep.ok(not shell.foreign, "ни одного запроса к чужим адресам (у приложения нет разрешения INTERNET)", shell.foreign[:3])
    rep.ok(not shell.missing, "страница просит только index.html и /__shared__/<id> — других файлов в assets/www нет",
           shell.missing[:5])
    rep.ok(not shell.repeated, "ни одного повторного или чужого запроса /__shared__/", shell.repeated[:3])
    rep.ok(not shell.files, "все переданные файлы забраны страницей — в памяти оболочки ничего не осталось", len(shell.files))
    if shell.browser_only:
        print(f"  (Chrome сам запросил {sorted(set(shell.browser_only))}; WebView значок вкладки не запрашивает)")
    print(f"\nИтог: проверок {rep.passed + len(rep.problems)}, замечаний {len(rep.problems)}")
    for msg in rep.problems:
        print(f"  замечание: {msg}")
    return 1 if rep.problems else 0


if __name__ == "__main__":
    sys.exit(main())
