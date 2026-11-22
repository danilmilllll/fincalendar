#!/usr/bin/env python3
"""Проверка веб-части в условиях Android-оболочки — в Google Chrome на компьютере, без телефона.

Повторяет то, что делает оболочка (android/, docs/tech/contracts.md, раздел 5):
  * страница открывается с https://appassets.androidplatform.net/index.html, файл — app/index.html;
  * любой другой адрес отклоняется (у приложения нет разрешения INTERNET) и попадает в отчёт;
  * на странице есть window.FinNative: platform() → 'android', version() → '3.0.0', openBankApps() → true;
  * с ключом --share ФАЙЛ — «поделиться выпиской»: тот же JavaScript, что вызывает MainActivity
    (берётся из MainActivity.java), передаёт метаданные в window.FinApp.onSharedFile, а байты отдаются
    один раз по адресу /__shared__/<id>;
  * кнопка «Назад» — тот же вызов FinApp.onBack(), что делает оболочка.

  python tools/android/emulate_shell.py
  python tools/android/emulate_shell.py --share data/statements/пример.pdf --shots qa/screenshots/android-shell

Нужен Python-пакет playwright и установленный Google Chrome. Код выхода: 0 — замечаний нет, 1 — есть.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import pathlib
import re
import secrets
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
WEB_APP = ROOT / "app" / "index.html"
MAIN_ACTIVITY = ROOT / "android" / "app" / "src" / "main" / "java" / "ru" / "kaizen" / "fincalendar" / "MainActivity.java"
ORIGIN = "https://appassets.androidplatform.net"
START_URL = ORIGIN + "/index.html"


def java_string(name: str) -> str:
    """Значение строковой константы из MainActivity.java (склейка литералов "..." + "...")."""
    source = MAIN_ACTIVITY.read_text(encoding="utf-8")
    m = re.search(r"\b" + re.escape(name) + r"\s*=\s*(.*?);\s*$", source, re.S | re.M)
    if not m:
        raise SystemExit(f"в MainActivity.java нет константы {name}")
    parts = re.findall(r'"((?:[^"\\]|\\.)*)"', m.group(1))
    return "".join(re.sub(r"\\(.)", lambda e: {"n": "\n", "t": "\t"}.get(e.group(1), e.group(1)), p) for p in parts)


def main() -> int:
    parser = argparse.ArgumentParser(description="Веб-часть Финкалендаря в условиях Android-оболочки (Chrome, без телефона).")
    parser.add_argument("--share", type=pathlib.Path, help="файл выписки (PDF или CSV), которым «поделились» с приложением")
    parser.add_argument("--shots", type=pathlib.Path, help="папка для снимков экрана 390×844")
    parser.add_argument("--wait", type=float, default=4.0, help="сколько секунд ждать после загрузки и после передачи файла")
    parser.add_argument("--headed", action="store_true", help="показать окно браузера")
    args = parser.parse_args()
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("нужен пакет playwright: python -m pip install playwright")
        return 1

    deliver_js = (java_string("JS_DELIVER_HEAD"), java_string("JS_DELIVER_TAIL"))
    back_js = java_string("JS_BACK")
    shared: dict[str, tuple[bytes, str]] = {}
    served: list[str] = []
    blocked: list[str] = []
    errors: list[str] = []
    problems: list[str] = []

    def handle(route):
        url = route.request.url
        path = url[len(ORIGIN):].split("?", 1)[0] if url.startswith(ORIGIN + "/") else None
        if path in ("/", "/index.html"):
            served.append(path)
            route.fulfill(status=200, body=WEB_APP.read_bytes(), headers={
                "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"})
        elif path and path.startswith("/__shared__/"):
            item = shared.pop(path[len("/__shared__/"):], None)  # одноразовая выдача, как в SharedFileStore
            served.append("/__shared__/…" if item else "/__shared__/ (повторно или неизвестный id)")
            if item:
                route.fulfill(status=200, body=item[0], headers={"Content-Type": item[1], "Cache-Control": "no-store"})
            else:
                route.fulfill(status=404, body=b"")
        elif url.startswith(("data:", "blob:")):
            route.continue_()
        else:
            blocked.append(url[:160])
            route.fulfill(status=403, body=b"")

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=not args.headed)
        context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                      service_workers="block", locale="ru-RU")
        context.route("**/*", handle)
        context.add_init_script("""
            window.__finNativeCalls = [];
            window.FinNative = {
              platform: function () { window.__finNativeCalls.push('platform'); return 'android'; },
              version: function () { window.__finNativeCalls.push('version'); return '3.0.0'; },
              openBankApps: function () { window.__finNativeCalls.push('openBankApps'); return true; }
            };
        """)
        page = context.new_page()
        page.on("console", lambda m: errors.append(m.text[:300]) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)[:300]))
        page.goto(START_URL, wait_until="load")
        page.wait_for_timeout(int(args.wait * 1000))
        if args.shots:
            args.shots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(args.shots / "shell-start-390x844.png"))

        has_hook = page.evaluate("() => !!(window.FinApp && typeof window.FinApp.onSharedFile === 'function')")
        print(f"страница: {START_URL}; window.FinApp.onSharedFile {'есть' if has_hook else 'нет'}")
        if args.share:
            data = args.share.read_bytes()
            mime = "application/pdf" if data[:1024].find(b"%PDF-") >= 0 else (mimetypes.guess_type(args.share.name)[0] or "text/csv")
            file_id = secrets.token_hex(16)
            shared[file_id] = (data, mime)
            meta = {"id": file_id, "name": args.share.name, "mime": mime, "size": len(data)}
            result = page.evaluate(f"() => {deliver_js[0]}{json.dumps(meta, ensure_ascii=False)}{deliver_js[1]}")
            print(f"передача файла {args.share.name} ({len(data)} байт): {result}")
            page.wait_for_timeout(int(args.wait * 1000))
            if file_id in shared:
                problems.append("веб-часть не забрала файл по адресу /__shared__/<id> "
                                "(нужен window.FinApp.onSharedFile или разбор очереди window.__finSharedQueue)")
            if args.shots:
                page.screenshot(path=str(args.shots / "shell-shared-390x844.png"))
        handled = page.evaluate(f"() => {back_js}")
        print(f"«Назад»: FinApp.onBack {'обработал' if handled else 'не обработал — оболочка перейдёт по истории или закроет экран'}")
        calls = page.evaluate("() => window.__finNativeCalls")
        print(f"вызовы FinNative: {calls or 'нет'}")
        browser.close()

    print(f"отдано оболочкой: {served}")
    for url in blocked:
        problems.append(f"запрос к чужому адресу (в оболочке будет отклонён): {url}")
    for e in errors:
        problems.append(f"ошибка в консоли: {e}")
    if not served or served[0] not in ("/", "/index.html"):
        problems.append("страница не загрузилась с адреса оболочки")
    for msg in problems:
        print(f"  замечание: {msg}")
    print("Итог: " + ("замечаний нет" if not problems else f"замечаний — {len(problems)}"))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
