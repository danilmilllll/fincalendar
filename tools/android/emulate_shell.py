#!/usr/bin/env python3
"""Проверка веб-части в условиях Android-оболочки — в Google Chrome на компьютере, без телефона и эмулятора.

Скрипт повторяет то, что делает оболочка (android/, docs/tech/contracts.md, раздел 5), и прогоняет сценарии моста
тем же JavaScript, который выполняет MainActivity (строки JS_* берутся из MainActivity.java):

  запуск         страница открывается с https://appassets.androidplatform.net/index.html; объект window.FinNative
                 есть до загрузки страницы (как после addJavascriptInterface); страница ставит FinApp.onSharedFile,
                 FinApp.onBack и FinApp.onSharedFileError и не подключает установку как PWA
  выписка        вкладка «Счета»: кнопка «Запросить выписку» и подпись для Android (откроется приложение банка) —
                 тексты из app/copy.md; согласие «Согласен, открыть приложение банка» → FinNative.openBankApps()
                 (системный выбор приложения банка), затем кнопка «Открыть приложение банка» ещё раз
  поделиться     файл из «Поделиться»: JS_DELIVER_HEAD + метаданные + JS_DELIVER_TAIL → страница один раз забирает
                 байты по адресу /__shared__/<id> → отчёт о разборе; в тексте страницы и в localStorage нет
                 персональных данных из выписки и фамилии из имени файла
  назад          JS_BACK: открыт лист — true; главный экран «Календарь» — false (оболочка закроет экран)
  ошибки         JS_SHARE_ERROR_HEAD с каждым кодом IncomingFiles (too_large, not_supported, read_failed, empty):
                 страница показывает ошибку сама, системное сообщение оболочки не нужно; read_failed оболочка
                 присылает и на подделанный Intent, и когда источник не отдал файл за READ_TIMEOUT_MS
  выбор файла    <input type="file">: accept совпадает с FILE_ACCEPT (app/src/bridge.js), выбор одного файла;
                 выбранный CSV разбирается до отчёта
  первый запуск  файл пришёл вместе с первым запуском: доставка сразу после загрузки страницы (onPageFinished),
                 на экране приветствие; «Назад» закрывает его, открывается согласие, затем отчёт
                 (CSV в windows-1251: оболочка не указывает кодировку в ответе)
  очередь        метаданные легли в window.__finSharedQueue раньше, чем страница поставила FinApp.onSharedFile
                 (JS_DELIVER вернул 'queued'): страница разбирает очередь сама, JS_DRAIN после этого — 'empty'
  день выплаты   «Мои данные» → согласие на предложения; «О приложении» → «Демо» → «Показать клиента с запасом»;
                 «Назад» (JS_BACK) по листам; карточка дня выплаты без ползунка: «Отложить …» касанием — сразу
                 подтверждение перевода, «Назад» — без перевода; «Выбрать сумму» — лист с ползунком: бегунок тянется
                 пальцем (касания экрана через CDP) в обе стороны, сумма на кнопке и для экранного диктора
                 меняется, лист и страница при этом не прокручиваются, событий сценариев при движении нет;
                 «Как посчитали» касанием, «Назад» — снова «Выбрать сумму» с той же суммой, затем к карточке
  покупка        «Планирую покупку» касанием: экран во весь рост, что покупаете, сумма и дата, одна кредитная строка, «Сравнить
                 с кредитом» (продукт с переплатой — «Кредит на покупку», тексты из app/copy.md), срок; «Условия
                 продукта» (кредитная карта и кредит на покупку) — лист внутри приложения: ни одного
                 запроса, ни одного перехода и нового окна (во внешнем браузере оболочка адреса не открывает,
                 см. check_shell.py), window.open не вызывается; «Назад» — к расчёту, затем к календарю
  во время       файл из «Поделиться» приходит, пока разбирается другая выписка: тост очереди, байты забраны один
  разбора        раз; после закрытия отчёта второй файл разбирается в новом листе без повторного запроса

Имя файла в метаданных — то, что передаёт оболочка (IncomingFiles.nameFor: statement.pdf или statement.csv).
Как оболочка, скрипт отдаёт только index.html и одноразовые файлы /__shared__/<id>; другой путь своего адреса
получает 404 (в assets его нет), чужой адрес — 403 (у приложения нет разрешения INTERNET). Всё это попадает в отчёт.

  python tools/android/emulate_shell.py                        # веб-часть — app/index.html
  python tools/android/emulate_shell.py --apk                  # веб-часть из release/Finkalendar-3.0.0.apk
  python tools/android/emulate_shell.py --share выписка.pdf --shots папка-для-снимков

Чего скрипт не проверяет: системный WebView конкретного телефона, Java-код оболочки (его проверяют check_shell.py
и build_apk.py), «Поделиться» из настоящих приложений банков, системный выбор даты и экранную клавиатуру.
Касания — сенсорный ввод Chrome в режиме телефона, а не палец на настоящем экране.
Нужны Python-пакет playwright и Google Chrome. Код выхода: 0 — замечаний нет, 1 — есть.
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
import build_apk  # noqa: E402 — сверка веб-части APK с app/index.html та же, что в build_apk.py --check-fresh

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
# Длинная выписка (10 страниц): её разбор идёт заметное время — за это время приходит второй файл
LONG_PDF = SAMPLES / "layout-ten-pages.pdf"
# Расчёт покупки — как в qa/tools/app_flows.py: 50 000 ₽ к 10 декабря у клиента с запасом
BUY_WHAT, BUY_AMOUNT, BUY_DATE = "Коляска", "50000", "2026-12-10"
QUEUED_TOAST = "Разберём его, когда закончите"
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
// Новое окно в оболочке не открывается (setSupportMultipleWindows(false)); здесь считаем попытки
window.__finOpenCalls = 0;
window.open = function () { window.__finOpenCalls += 1; return null; };
"""
JS_SCROLL_TO = "(sel) => { const el = document.querySelector(sel); if (el) el.scrollIntoView({ block: 'center' }); return !!el; }"
JS_SHEET_OPEN = "() => document.getElementById('wrap').classList.contains('open')"
# Ширина бегунка — из правила ::-webkit-slider-thumb в стилях страницы: getComputedStyle для этого
# псевдоэлемента в Chrome возвращает ширину всего поля, а не бегунка
JS_SLIDER = """(sel) => { const r = document.querySelector(sel); if (!r) return null;
  let w = NaN;
  for (const sheet of document.styleSheets) {
    let rules = [];
    try { rules = sheet.cssRules; } catch (e) { continue; }
    for (const rule of rules) {
      if (rule.selectorText && rule.selectorText.includes('::-webkit-slider-thumb') && rule.style.width) w = parseFloat(rule.style.width);
    }
  }
  return { min: +r.min, max: +r.max, step: +r.step, value: +r.value,
           thumb: Number.isFinite(w) && w > 0 && w < r.clientWidth / 2 ? w : 24, text: r.getAttribute('aria-valuetext') || '' }; }"""
JS_SCROLL_POS = ("() => [document.getElementById('scroll').scrollTop, document.getElementById('sheet').scrollTop, "
                 "window.scrollX, window.scrollY]")
COPY_MD = ROOT / "app" / "copy.md"


def copy_texts(path: pathlib.Path = COPY_MD) -> dict[str, str]:
    """Тексты интерфейса из app/copy.md (таблицы «Ключ | … | Текст»), как их читает app/build.mjs: &nbsp; → пробел
    (сравнение идёт без различия обычного и неразрывного пробелов), экранированная черта — обычная черта;
    при повторе ключа берётся последний текст."""
    out: dict[str, str] = {}
    if not path.exists():
        return out
    header: list[str] | None = None
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line.startswith("|"):
            header = None
            continue
        cells = [c.strip() for c in re.split(r"(?<!\\)\|", line.strip("|"))]
        if header is None:
            header = cells
            continue
        if all(re.fullmatch(r":?-{2,}:?", c) for c in cells) or header[0] != "Ключ" or "Текст" not in header:
            continue
        key = cells[0].strip("`").strip()
        ti = header.index("Текст")
        if re.fullmatch(r"[a-z0-9_.]+", key) and ti < len(cells):
            out[key] = cells[ti].replace("&nbsp;", " ").replace("\\|", "|").strip()
    return out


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
        # Новые окна и вкладки (target=_blank, window.open): в оболочке их нет, здесь каждое — замечание
        self._pages: list = []
        self.ctx.on("page", lambda pg: self._pages.append(pg))
        self.page = self.ctx.new_page()
        self.errors: list[str] = []
        self.requests: list[str] = []
        self.navigations: list[str] = []
        self._cdp = None
        self.page.on("console", lambda m: self.errors.append(m.text[:300]) if m.type == "error" else None)
        self.page.on("pageerror", lambda e: self.errors.append(str(e)[:300]))
        self.page.on("request", lambda r: None if r.url.startswith(("data:", "blob:")) else self.requests.append(r.url[:160]))
        self.page.on("framenavigated",
                     lambda fr: self.navigations.append(fr.url[:160]) if fr == self.page.main_frame else None)

    @property
    def popups(self) -> list[str]:
        """Окна, кроме самой страницы приложения."""
        return [(p.url or "about:blank")[:160] for p in self._pages if p != self.page]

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

    def tap(self, selector: str, wait: int = 450) -> bool:
        """Касание пальцем (сенсорный ввод Chrome в режиме телефона), а не щелчок мышью."""
        loc = self.page.locator(selector).first
        try:
            loc.scroll_into_view_if_needed(timeout=5000)
            loc.tap(timeout=5000)
        except Exception:  # noqa: BLE001
            return False
        self.page.wait_for_timeout(wait)
        return True

    def cdp(self):
        if self._cdp is None:
            self._cdp = self.ctx.new_cdp_session(self.page)
        return self._cdp

    def slider(self, selector: str) -> dict | None:
        return self.page.evaluate(JS_SLIDER, selector)

    def drag_slider(self, selector: str, dx: float, steps: int = 12) -> tuple[list, list]:
        """Палец ставится на бегунок ползунка и ведёт его на dx пикселей: touchStart → touchMove → touchEnd (CDP).
        Возвращает положение прокрутки страницы до касания и после него."""
        self.page.evaluate(JS_SCROLL_TO, selector)
        self.page.wait_for_timeout(250)
        box = self.page.locator(selector).first.bounding_box()
        s = self.slider(selector)
        before = self.page.evaluate(JS_SCROLL_POS)
        if not box or not s:
            return before, before
        x0 = box["x"] + s["thumb"] / 2 + (s["value"] - s["min"]) / max(1, s["max"] - s["min"]) * (box["width"] - s["thumb"])
        y0 = box["y"] + box["height"] / 2
        cdp = self.cdp()
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x0, "y": y0}]})
        for i in range(1, steps + 1):
            # палец ведёт не идеально ровно: лёгкое дрожание по вертикали не должно прокручивать страницу
            cdp.send("Input.dispatchTouchEvent",
                     {"type": "touchMove", "touchPoints": [{"x": x0 + dx * i / steps, "y": y0 + (1 if i % 2 else -1)}]})
            self.page.wait_for_timeout(16)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        self.page.wait_for_timeout(300)
        return before, self.page.evaluate(JS_SCROLL_POS)

    def text(self, selector: str) -> str:
        loc = self.page.locator(selector)
        return loc.first.inner_text().replace("\xa0", " ") if loc.count() else ""

    def count(self, selector: str) -> int:
        return self.page.locator(selector).count()

    def sheet_open(self) -> bool:
        return self.page.evaluate(JS_SHEET_OPEN)

    def events(self, name: str) -> list[dict]:
        return self.page.evaluate("(n) => (window.__fcEvents || []).filter((e) => e.name === n)", name)

    def scenario_events(self) -> int:
        return self.page.evaluate("() => (window.__fcEvents || []).filter((e) => e.name.startsWith('scenario_')).length")

    def isolation(self) -> dict:
        """Сколько было запросов, переходов, новых окон и вызовов window.open — для сравнения «до» и «после»."""
        return {"requests": len(self.requests), "navigations": len(self.navigations), "popups": len(self.popups),
                "open": self.page.evaluate("() => window.__finOpenCalls || 0"), "url": self.page.url,
                # метка документа: та же — страница не перезагружалась и не сменилась
                "doc": self.page.evaluate("() => (window.__docMark = window.__docMark || String(Math.random()))")}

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
        rep.ok(not self.popups, f"{label}: ни одного нового окна или вкладки", self.popups[:3])
        if self._cdp is not None:
            self._cdp.detach()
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


def money(value: float) -> str:
    """Сумма так, как её пишет интерфейс: 44 000 (разделитель разрядов — пробел после нормализации)."""
    return f"{int(round(value)):,}".replace(",", " ")


def plain(text: str) -> str:
    return (text or "").replace("\xa0", " ").replace(" ", " ")


def back_until_closed(ph: Phone, limit: int = 6) -> bool:
    """«Назад» оболочки (JS_BACK), пока открыт лист: каждый раз страница должна ответить true."""
    for _ in range(limit):
        if not ph.sheet_open():
            return True
        if ph.back() is not True:
            return False
        ph.page.wait_for_timeout(350)
    return not ph.sheet_open()


def reserve_client(rep: Report, ph: Phone, texts: dict[str, str]) -> bool:
    """«Счета» → «Мои данные»: согласие на предложения банка; «О приложении» → «Демо» → «Показать клиента с запасом»;
    «Назад» — к календарю."""
    ph.tap('#seg [data-v="accounts"]', 350)
    ph.tap('#scroll [data-act="mydata"]', 450)
    if ph.page.get_attribute('#sheet [data-act="offers-toggle"]', "aria-checked") != "true":
        ph.tap('#sheet [data-act="offers-toggle"]', 450)
        ph.tap('#sheet [data-act="offers-consent"][data-v="1"]', 500)
    consent = ph.page.evaluate("() => window.__fc.state.offersConsent === true")
    no_demo_here = ph.count('#sheet [data-act="whatif"]') == 0
    rep.ok(consent and no_demo_here, "«Мои данные» касаниями: согласие на предложения банка включено; переключателя "
                                     "«Показать клиента с запасом» здесь нет", f"согласие {consent}, переключатель здесь {not no_demo_here}")
    closed_data = back_until_closed(ph)
    ph.tap('#hdr [data-act="about"]', 450)
    about = ph.title()
    switch = plain(ph.text('#sheet [data-act="whatif"]'))
    want_switch = plain(texts.get("scn.demo.whatif", ""))
    ph.tap('#sheet [data-act="whatif"]', 450)
    reserve = ph.page.evaluate("() => window.__fc.ui.reserve === true")
    rep.ok(closed_data and about == plain(texts.get("about.title", "")) and bool(want_switch) and want_switch in switch and reserve,
           f"«О приложении» касанием → «Демо» → «{want_switch}» включён", f"лист «{about}», «{switch[:60]}», клиент с запасом {reserve}")
    closed = back_until_closed(ph)
    to_month = ph.back() is True and ph.page.evaluate("() => window.__fc.ui.view") == "month"
    ph.page.wait_for_timeout(300)
    badge = (plain(ph.text("#whatif")).strip().splitlines() or [""])[0]
    rep.ok(closed and to_month and "условно" in badge,
           f"«Назад» закрывает листы и возвращает на «Календарь»; в шапке метка «{badge}»", f"{closed}, {to_month}")
    return consent and reserve and to_month


def scenario_payday(rep: Report, ph: Phone, shots: pathlib.Path | None, texts: dict[str, str]) -> None:
    """Карточка дня выплаты у клиента с запасом: «Отложить …» — сразу подтверждение, «Назад» — без перевода;
    «Выбрать сумму» — лист с ползунком, палец ведёт бегунок; «Как посчитали»; «Назад» по листам."""
    ph.page.evaluate(JS_SCROLL_TO, "#scn-pay")
    ph.page.wait_for_timeout(450)
    card = plain(ph.text("#scn-pay"))
    short = (ph.count("#scn-pay #scnRange") == 0 and ph.count('#scn-pay [data-act="scn-choose"]') == 1
             and ph.count('#scn-pay [data-act="scn-save-now"]') == 1)
    rep.ok("свободно" in card and short,
           "карточка дня выплаты на «Календаре»: «По прогнозу свободно …», кнопка «Отложить …» и ссылка «Выбрать сумму»; "
           "ползунка в самой карточке нет", card[:160])
    ph.shot(shots, "payday")
    if not short:
        return
    actions0 = len(ph.events("scenario_action"))
    # «Отложить N ₽» касанием — сразу подтверждение перевода; «Назад» закрывает его без перевода
    save_label = plain(ph.text('#scn-pay [data-act="scn-save-now"]')).strip()
    amount = re.search(r"\d[\d ]*\d|\d", save_label)
    ph.tap('#scn-pay [data-act="scn-save-now"]', 500)
    confirm = plain(ph.title()).strip()
    rep.ok(bool(amount) and confirm.startswith("Перевести") and confirm.endswith("?") and amount.group(0) in confirm,
           f"«{save_label}» касанием — сразу подтверждение «{confirm}»", confirm)
    back = ph.back() is True
    ph.page.wait_for_timeout(350)
    rep.ok(back and not ph.sheet_open() and len(ph.events("scenario_action")) == actions0
           and ph.count('#scn-pay [data-act="scn-choose"]') == 1,
           "«Назад» закрывает подтверждение: перевода нет, карточка на месте")
    # «Выбрать сумму» — лист с ползунком: бегунок ведёт палец
    rng = "#sheet #scnRange"
    ph.tap('#scn-pay [data-act="scn-choose"]', 550)
    title = ph.title()
    s0 = ph.slider(rng)
    rep.ok(title == plain(texts.get("scn.payday.choose", "")) and bool(s0) and s0["min"] < s0["value"] < s0["max"]
           and s0["step"] > 0,
           f"«{title}» касанием — лист с ползунком суммы"
           + (f" {money(s0['min'])}–{money(s0['max'])} ₽, шаг {money(s0['step'])} ₽, стоит на {money(s0['value'])} ₽" if s0 else ""),
           title)
    if not s0:
        return
    events0 = ph.scenario_events()
    # сдвиг пальца в пикселях → ожидаемое изменение суммы: ход бегунка — ширина поля без ширины бегунка
    width = (ph.page.locator(rng).bounding_box() or {}).get("width", 0) - s0["thumb"]
    per_px = (s0["max"] - s0["min"]) / width if width > 0 else 0

    def near(got: float, start: float, dx: float) -> bool:
        want = min(s0["max"], max(s0["min"], start + dx * per_px))
        return abs(got - want) <= 2 * s0["step"]

    scroll0, scroll1 = ph.drag_slider(rng, 80)
    s1 = ph.slider(rng)
    go = plain(ph.text("#sheet #scnGo"))
    rep.ok(s1["value"] > s0["value"] and near(s1["value"], s0["value"], 80) and money(s1["value"]) in go
           and money(s1["value"]) in plain(s1["text"]),
           f"палец ведёт бегунок на 80 пикселей вправо: {money(s0['value'])} → {money(s1['value'])} ₽, сумма на кнопке "
           f"«{go}» и в подписи для экранного диктора меняется вместе с ним", f"{s1['value']}, «{go}», «{s1['text'][:80]}»")
    rep.ok(scroll1 == scroll0, "пока палец ведёт бегунок, лист и страница не прокручиваются", f"{scroll0} → {scroll1}")
    ph.shot(shots, "payday-choose")
    scroll2, scroll3 = ph.drag_slider(rng, -150)
    s2 = ph.slider(rng)
    go = plain(ph.text("#sheet #scnGo"))
    rep.ok(s2["value"] < s1["value"] and near(s2["value"], s1["value"], -150) and money(s2["value"]) in go
           and (s2["value"] - s2["min"]) % s2["step"] == 0 and scroll3 == scroll2,
           f"и на 150 пикселей влево: {money(s1['value'])} → {money(s2['value'])} ₽ с шагом ползунка, кнопка «{go}»",
           f"{s2['value']}, прокрутка {scroll2} → {scroll3}")
    rep.ok(ph.scenario_events() == events0, "движение ползунка не пишет событий сценариев (решение — только кнопкой)",
           ph.scenario_events() - events0)
    ph.tap('#sheet [data-act="scn-calc"]', 450)
    calc = ph.title()
    rep.ok("Как посчитали" in calc, f"«Как посчитали» касанием — лист «{calc}»", calc)
    back_choose = ph.back() is True
    ph.page.wait_for_timeout(350)
    kept = (ph.slider(rng) or {}).get("value")
    rep.ok(back_choose and ph.title() == title and kept == s2["value"],
           f"«Назад» с «Как посчитали» — снова «{title}», сумма {money(s2['value'])} ₽ сохранилась", f"«{ph.title()}», {kept}")
    closed = ph.back() is True
    ph.page.wait_for_timeout(350)
    rep.ok(closed and not ph.sheet_open() and ph.count('#scn-pay [data-act="scn-choose"]') == 1
           and len(ph.events("scenario_action")) == actions0,
           "второе «Назад» закрывает лист: перевода нет, карточка на месте")


def terms_isolated(rep: Report, ph: Phone, before: dict, label: str, shots: pathlib.Path | None, shot: str) -> None:
    """Лист «Условия …»: внутри приложения, без запросов, переходов, новых окон и window.open."""
    title = ph.title()
    plate = ph.page.evaluate("() => [...document.querySelectorAll('#sheet .plate p')].map((p) => p.textContent)")
    text = plain(ph.text("#sheet"))
    rep.ok(title.startswith("Условия") and bool(plate) and plain(plate[0]).startswith("Полная стоимость кредита")
           and "На пилоте здесь откроется страница продукта" in text,
           f"{label}: лист «{title}» внутри приложения, полная стоимость кредита — первой строкой", plain(plate[0])[:80] if plate else "")
    after = ph.isolation()
    rep.ok(after["requests"] == before["requests"], f"{label}: ни одного сетевого запроса", ph.requests[before["requests"]:][:3])
    # «Назад» по листам — записи истории (history.pushState) на том же адресе: это не переход; переход — другой
    # адрес или новый документ
    foreign = [u for u in ph.navigations[before["navigations"]:] if u != START_URL]
    rep.ok(not foreign and after["url"] == START_URL and after["doc"] == before["doc"],
           f"{label}: страница не уходит со своего адреса и не перезагружается (переходов нет)",
           foreign[:3] or ("новый документ" if after["doc"] != before["doc"] else after["url"]))
    rep.ok(after["popups"] == before["popups"] and after["open"] == before["open"],
           f"{label}: не открывается ни новое окно, ни внешний браузер (window.open не вызывается)",
           f"окон {after['popups'] - before['popups']}, window.open {after['open'] - before['open']}")
    ph.shot(shots, shot)


def scenario_purchase(rep: Report, ph: Phone, shots: pathlib.Path | None, texts: dict[str, str] | None = None) -> None:
    """«Планирую покупку» касаниями: расчёт, одна кредитная строка, «Сравнить с кредитом», «Условия продукта», «Назад».

    Продукт с переплатой интерфейс называет кредитом («Кредит на покупку {amount} ₽ с переплатой»), слово
    «рассрочка» — только без переплаты; название и кнопка берутся из app/copy.md (scn.inst.title,
    scn.credit.compare_inst), как их встраивает сборка."""
    texts = texts or {}
    inst_name = (texts.get("scn.inst.title") or "Кредит на покупку").split("{")[0].strip()
    compare_btn = texts.get("scn.credit.compare_inst") or "Сравнить с кредитом"
    before = ph.isolation()
    bank_calls = ph.calls("openBankApps")
    ph.page.evaluate(JS_SCROLL_TO, '#b-fc [data-act="buy-open"]')
    ph.tap('#b-fc [data-act="buy-open"]', 500)
    full = ph.page.evaluate("() => document.getElementById('wrap').classList.contains('full')")
    rep.ok(full and ph.count("#sheet #bAmt") == 1, "«Планирую покупку» касанием — экран во весь рост с суммой и датой", full)
    # «Что покупаете» — обязательное поле: без него «Посчитать» не нажимается
    if ph.count("#sheet #bWhat") == 1:
        ph.page.fill("#bWhat", BUY_WHAT)
    ph.page.fill("#bAmt", BUY_AMOUNT)
    ph.page.fill("#bDate", BUY_DATE)
    ph.tap("#bGo", 600)
    answer = plain(ph.text("#sheet #bAns"))
    rep.ok(bool(answer) and ph.count("#sheet .vrow.credit") == 1,
           f"расчёт покупки {money(int(BUY_AMOUNT))} ₽ к 10 декабря: ответ «{answer[:60]}», одна кредитная строка",
           f"кредитных строк {ph.count('#sheet .vrow.credit')}")
    ph.shot(shots, "purchase")
    ph.tap('#bCredit [data-act="scn-terms"]', 500)
    terms_isolated(rep, ph, before, "«Посмотреть условия карты»", shots, "terms")
    rep.ok(ph.back() is True and (ph.page.wait_for_timeout(350) or True) and ph.count("#sheet #bAns") == 1,
           "«Назад» с листа условий — к расчёту покупки")
    ph.tap('#sheet [data-act="buy-compare"]', 450)
    credit = plain(ph.text("#bCredit"))
    rep.ok(ph.count("#sheet .vrow.credit") == 1 and inst_name in credit,
           f"«{compare_btn}» меняет ту же строку на «{inst_name} …»: кредитная строка по-прежнему одна", credit[:80])
    ph.tap('#bCredit [data-act="buy-term"]:not(.off)', 350)
    ph.tap('#bCredit [data-act="scn-terms"]', 500)
    terms_isolated(rep, ph, before, "«Посмотреть условия кредита на покупку»", None, "")
    rep.ok(ph.calls("openBankApps") == bank_calls, "в расчёте покупки оболочку не просят открыть другие приложения",
           ph.calls("openBankApps") - bank_calls)
    back_calc = ph.back() is True and (ph.page.wait_for_timeout(350) or True) and ph.count("#sheet #bAns") == 1
    closed = ph.back() is True and (ph.page.wait_for_timeout(400) or True) and not ph.sheet_open()
    rep.ok(back_calc and closed and ph.back() is False,
           "«Назад»: условия → расчёт → «Календарь»; на «Календаре» страница отвечает false", f"{back_calc}, {closed}")


def scenario_share_while_parsing(rep: Report, browser, shell: Shell, js: dict[str, str], stub: str, meta_of,
                                 second: pathlib.Path, shots: pathlib.Path | None) -> None:
    """Второй файл из «Поделиться», пока разбирается первый: тост очереди, разбор после закрытия отчёта."""
    d = Phone(browser, shell, js, stub)
    d.start()
    d.ready()
    first = LONG_PDF.read_bytes()
    id1 = shell.put(first, file_mime(first))
    r1 = d.deliver(meta_of(id1, first))
    step = d.wait_step(["consent"])
    rep.ok(r1 == "delivered" and step == "consent", f"первая выписка ({LONG_PDF.name}) из «Поделиться»: сначала согласие",
           f"{r1}, шаг {step}")
    data = second.read_bytes()
    id2 = shell.put(data, file_mime(data))
    # согласие и сразу второй файл — как onNewIntent, пока идёт разбор первого
    started, r2 = d.run("(() => { const b = document.querySelector('#sheet [data-act=\"imp-consent\"]'); if (b) b.click(); "
                        "const s = window.__fc.importStep; return [s, " + deliver_code(js, meta_of(id2, data)) + "]; })()")
    try:
        d.page.wait_for_function("() => !!window.__fc.ui.queuedShared || window.__fc.importStep === 'report'", timeout=WAIT_MS)
    except Exception:  # noqa: BLE001
        pass
    queued = d.page.evaluate("() => !!window.__fc.ui.queuedShared")
    toast = plain(d.text("#toast"))
    rep.ok(started == "progress" and r2 == "delivered" and queued and QUEUED_TOAST in toast,
           f"второй файл во время разбора: JS_DELIVER — 'delivered', тост «{toast.strip()}», файл ждёт",
           f"шаг {started}, {r2}, в очереди {queued}, тост «{toast}»")
    rep.ok(d.wait_fetched(id2) and shell.fetched.get(id2) == 1 and id2 not in shell.files,
           "байты второго файла забраны один раз сразу — в памяти оболочки он не задерживается", shell.fetched.get(id2))
    d.shot(shots, "share-queue")
    step = d.wait_step(["report", "error", "password"], timeout=90_000)
    files = d.events("statement_import_file")
    rep.ok(step == "report" and len(files) == 1 and d.page.evaluate("() => !!window.__fc.ui.queuedShared"),
           "первая выписка разобрана до отчёта, вторая ещё ждёт", f"шаг {step}, файлов {len(files)}")
    back = d.back()
    try:
        d.page.wait_for_function("() => window.__fc.importStep === 'report' && !window.__fc.ui.queuedShared", timeout=90_000)
    except Exception:  # noqa: BLE001
        pass
    files = d.events("statement_import_file")
    opens = d.events("statement_import_open")
    rep.ok(back is True and len(files) == 2 and files[-1].get("via") == "share" and opens and opens[-1].get("entry") == "share"
           and d.step() == "report",
           "«Назад» закрывает первый отчёт — второй файл открывается в новом листе и разбирается без повторного согласия",
           f"{back}, файлов {len(files)}, шаг {d.step()}")
    rep.ok(shell.fetched.get(id2) == 1 and not shell.repeated, "второй файл повторно у оболочки не запрашивался", shell.repeated[:3])
    text = d.visible_text_and_storage()
    pii = truth_pii(LONG_PDF)[0] + truth_pii(second)[0]
    leaked = [v for v in pii if v in text]
    rep.ok(not leaked, f"в тексте страницы и в localStorage нет персональных данных обеих выписок ({len(pii)} значений)",
           leaked[:3])
    d.shot(shots, "share-second-report")
    rep.ok(d.close_sheets(), "«Назад» закрывает второй отчёт без добавления выписки")
    d.finish(rep, "«Поделиться» во время разбора")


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
    print(f"веб-часть: {source}, {len(html)} байт, SHA-256 {digest}")
    if args.apk:
        # как build_apk.py --check-fresh: различие только в переводах строк (CRLF в клоне) отставанием не считается
        same, note = build_apk.same_web(html, WEB_APP.read_bytes()) if WEB_APP.exists() else (False, "")
        rep.ok(same, "веб-часть в APK совпадает с app/index.html" + (f" по содержимому: {note}" if note else ""),
               "APK собран из другой версии — пересоберите: npm run android")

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
    # Имя файла в метаданных — как IncomingFiles.nameFor: только формат, исходное имя оболочка не передаёт
    shell_names = {"application/pdf": check_shell.java_const(sources, "IncomingFiles", "NAME_PDF"),
                   "text/csv": check_shell.java_const(sources, "IncomingFiles", "NAME_CSV")}
    if not all(isinstance(v, str) for v in shell_names.values()):
        print("в IncomingFiles.java нет констант NAME_PDF и NAME_CSV")
        return 1

    def meta_of(file_id: str, data: bytes) -> dict:
        mime = file_mime(data)
        return {"id": file_id, "name": shell_names[mime], "mime": mime, "size": len(data)}

    bridge_js = check_shell.BRIDGE_JS.read_text(encoding="utf-8") if check_shell.BRIDGE_JS.exists() else ""
    file_accept = check_shell.js_const(bridge_js, "FILE_ACCEPT")
    version_m = re.search(r"versionName\s*=\s*'([^']+)'", GRADLE_APP.read_text(encoding="utf-8")) if GRADLE_APP.exists() else None
    stub = NATIVE_STUB % json.dumps(version_m.group(1) if version_m else "3.0.0")
    # Тексты интерфейса — из app/copy.md, как их встраивает сборка: проверки не расходятся с текстами
    texts = copy_texts()
    if not texts:
        print(f"нет текстов интерфейса в {rel(COPY_MD)}")
        return 1
    read_timeout = check_shell.java_const(sources, "IncomingFiles", "READ_TIMEOUT_MS")
    for path in (args.share, PICK_CSV, FIRST_RUN_CSV, LONG_PDF):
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
        a.click('#seg [data-v="accounts"]')
        entry = '#scroll [data-act="import-open"][data-entry="accounts"]'
        label = plain(a.text(entry)).strip()
        hint = plain(a.text("#scroll .add-block .sub")).strip()
        want_label, want_hint, pc_hint = (plain(texts.get(k, "")) for k in ("acc.add", "acc.add_hint", "acc.add_hint_pc"))
        rep.ok(bool(want_label) and label == want_label and bool(want_hint) and hint == want_hint and hint != pc_hint,
               f"вкладка «Счета»: кнопка «{label}», под ней подпись для Android — «{hint[:70]}…» (acc.add_hint, а не подпись ПК)",
               f"«{label}» | «{hint}»")
        opened = a.click(entry)
        rep.ok(opened and a.step() == "consent", f"«{label}» → сначала согласие на обработку выписки", f"шаг {a.step()}")
        accept = plain(a.text('#sheet [data-act="imp-consent"]')).strip()
        want_accept = plain(texts.get("import.consent.accept_bank", ""))
        rep.ok(bool(want_accept) and accept == want_accept,
               f"кнопка согласия в оболочке — «{accept}» (import.consent.accept_bank)", f"«{accept}»")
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
        file_id = shell.put(data, mime)
        meta = meta_of(file_id, data)
        rep.ok(meta["name"] in ("statement.pdf", "statement.csv"),
               f"оболочка передаёт имя «{meta['name']}»: исходное имя файла (часто с ФИО) в страницу не попадает", meta["name"])
        result = a.deliver(meta)
        rep.ok(result == "delivered", "JS_DELIVER: FinApp.onSharedFile на месте — 'delivered'", result)
        step = a.wait_step(["report", "error", "password", "consent"])
        rep.ok(shell.fetched.get(file_id) == 1 and file_id not in shell.files,
               "страница забрала байты один раз по адресу оболочки, файл удалён из памяти", shell.fetched.get(file_id))
        rep.ok(step == "report", f"разбор выписки дошёл до отчёта: «{a.title()}»", f"шаг {step}")
        text = a.visible_text_and_storage()
        leaked = [v for v in pii if v in text] + ([surname] if surname and surname in text else [])
        rep.ok(not leaked, f"в тексте страницы и в localStorage нет персональных данных из выписки "
                           f"({len(pii)} значений по эталону) и фамилии клиента", leaked[:3])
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
        why = {"read_failed": "ошибка чтения, подделанный Intent или источник молчит дольше "
                              + (f"{read_timeout // 1000} с" if isinstance(read_timeout, int) else "срока чтения"),
               "too_large": "больше предела оболочки", "not_supported": "не PDF и не текст CSV", "empty": "пустой файл"}
        for code in error_codes:
            handled = a.share_error(code)
            a.page.wait_for_timeout(300)
            rep.ok(handled == "handled" and a.step() == "error",
                   f"{code} ({why.get(code, 'код оболочки')}): страница показала ошибку сама — «{a.title()}»",
                   f"{handled}, шаг {a.step()}")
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
        result = b.deliver(meta_of(file_id, data))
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
        early = deliver_code(js, meta_of(file_id, data))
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

        # ---------------- клиент с запасом: день выплаты и покупка ----------------
        rep.section("Клиент с запасом: карточка дня выплаты, ползунок пальцем, «Назад»")
        r = Phone(browser, shell, js, stub)
        r.start()
        rep.ok(r.ready(), "страница загрузилась и показала данные")
        if reserve_client(rep, r, texts):
            scenario_payday(rep, r, args.shots, texts)
            rep.section("«Планирую покупку» и «Условия продукта»: без сети, переходов и внешнего браузера")
            scenario_purchase(rep, r, args.shots, texts)
        r.finish(rep, "клиент с запасом")

        # ---------------- второй файл во время разбора ----------------
        rep.section(f"«Поделиться» во время разбора: {rel(args.share)} приходит, пока разбирается {rel(LONG_PDF)}")
        scenario_share_while_parsing(rep, browser, shell, js, stub, meta_of, args.share, args.shots)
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
