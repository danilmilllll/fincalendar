#!/usr/bin/env python3
"""Сборка APK Финкалендаря: веб-часть → Gradle → release/ → проверка APK.

  python tools/android/build_apk.py                     # release, подпись демо-ключом → release/Finkalendar-3.0.0.apk
  python tools/android/build_apk.py --debug             # отладочная сборка ru.kaizen.fincalendar.debug
  python tools/android/build_apk.py --skip-web-build    # не пересобирать app/index.html, взять текущий файл
  python tools/android/build_apk.py --clean             # собрать с нуля (после переименования папок ресурсов)
  python tools/android/build_apk.py --verify-only       # только проверить release/Finkalendar-3.0.0.apk
  python tools/android/build_apk.py --verify-only путь/к/файлу.apk
  python tools/android/build_apk.py --check-fresh       # APK собран из текущего app/index.html? (без SDK, код 1 — нет)

Шаги:
  1. веб-часть: node app/build.mjs --check сверяет app/index.html с исходниками app/src; если файл устарел —
     node app/build.mjs пересобирает его (пропуск шага: --skip-web-build). Если в файле переводы строк CRLF
     (клон с core.autocrlf=true), они приводятся к LF: в APK всегда идут байты с LF, как в репозитории;
  2. Gradle :app:assembleRelease (или assembleDebug): задача copyWebApp кладёт app/index.html в assets/www;
  3. копия в release/Finkalendar-3.0.0.apk и файл контрольной суммы release/Finkalendar-3.0.0.apk.sha256;
  4. проверка APK: пакет, версия, minSdk/targetSdk, ни одного разрешения, allowBackup=false,
     usesCleartextTraffic=false, наружу открыта только главная activity, у неё taskAffinity=""; подпись
     (apksigner) и отпечаток демо-ключа; выравнивание (zipalign); в архиве только код, ресурсы
     и assets/www/index.html, размер; assets/www/index.html совпадает с app/index.html (переводы строк
     CRLF в рабочей копии не считаются отличием); мост FinNative в коде; странице уходит только имя
     statement.pdf или statement.csv; адресов для внешнего браузера в коде нет.

Инструменты ищутся по порядку: ключи --java-home/--sdk-dir → android/.toolchain/android-toolchain.json
(пишет setup_toolchain.py) → переменные JAVA_HOME и ANDROID_HOME → стандартные папки установки.
Gradle: установленный Gradle 8.7, иначе обёртка android/gradlew (--use-wrapper — только обёртка).
Продакшен-подпись: переменные FINCAL_RELEASE_KEYSTORE, FINCAL_RELEASE_STORE_PASSWORD, FINCAL_RELEASE_KEY_ALIAS,
FINCAL_RELEASE_KEY_PASSWORD (см. docs/tech/android.md).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
ANDROID = ROOT / "android"
WEB_APP = ROOT / "app" / "index.html"
RELEASE_DIR = ROOT / "release"
DEFAULT_STATE_DIR = ANDROID / ".toolchain"
PACKAGE = "ru.kaizen.fincalendar"
VERSION = "3.0.0"
VERSION_CODE = "30000"
GRADLE_VERSION = "8.7"
BUILD_TOOLS = "34.0.0"
PLATFORM = "android-34"
# Предел размера APK: оболочка без библиотек плюс сжатая веб-часть; больше — в архив попало лишнее
MAX_APK_BYTES = 5_000_000
# Что может лежать в APK: код, manifest, ресурсы, веб-часть и служебные файлы сборки и подписи
APK_ENTRY = re.compile(r"AndroidManifest\.xml|classes\d*\.dex|resources\.arsc|res/[\w./-]+|assets/www/index\.html"
                       r"|META-INF/[\w./-]+")
EXE = ".exe" if os.name == "nt" else ""
BAT = ".bat" if os.name == "nt" else ""
HOME = pathlib.Path.home()

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import check_shell  # noqa: E402 — правила manifest общие со статической проверкой


def log(message: str) -> None:
    print(time.strftime("%H:%M:%S"), message, flush=True)


def fail(message: str, code: int = 1):
    print(f"ошибка: {message}", file=sys.stderr, flush=True)
    raise SystemExit(code)


def sha256(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def lf(data: bytes) -> bytes:
    """Переводы строк — только LF, как в node app/build.mjs --check (CRLF и одиночный CR → LF)."""
    return re.sub(rb"\r\n?", b"\n", data)


def same_web(apk_web: bytes, repo_web: bytes) -> tuple[bool, str]:
    """Веб-часть в APK и app/index.html: (содержимое совпадает, пояснение). Различие только в переводах строк
    не считается отличием: браузер приводит CRLF к LF ещё до разбора страницы, и build.mjs --check тоже."""
    if apk_web == repo_web:
        return True, ""
    if lf(apk_web) != lf(repo_web):
        return False, ""
    if b"\r" in repo_web and b"\r" not in apk_web:
        return True, ("app/index.html с переводами строк CRLF (клон с core.autocrlf=true) — содержимое совпадает; "
                      "в APK байты с LF, как в репозитории")
    return True, ("веб-часть в APK с переводами строк CRLF — содержимое совпадает с app/index.html; "
                  "пересоберите APK, чтобы в нём были байты с LF, как в репозитории")


# ----------------------------------------------------------------------------------------------
# Инструменты
# ----------------------------------------------------------------------------------------------

def load_state(state_dir: pathlib.Path) -> dict:
    path = state_dir / "android-toolchain.json"
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        log(f"не удалось прочитать {path}, ищу инструменты в окружении")
        return {}


def java_major(java_home: pathlib.Path) -> int | None:
    java = java_home / "bin" / ("java" + EXE)
    if not java.exists():
        return None
    try:
        r = subprocess.run([str(java), "-version"], capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=120)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r'version "(?:1\.)?(\d+)', r.stderr + r.stdout)
    return int(m.group(1)) if m else None


def pick_java(args, state: dict) -> pathlib.Path:
    candidates = [args.java_home, state.get("java_home"), os.environ.get("JAVA_HOME"), HOME / ".jdks" / "temurin-17"]
    seen = []
    for c in candidates:
        if not c:
            continue
        path = pathlib.Path(c)
        major = java_major(path)
        seen.append(f"{path} ({'нет java' if major is None else 'Java ' + str(major)})")
        if major is not None and 17 <= major <= 21:
            if major != 17:
                log(f"внимание: Java {major}; сборка проверялась на JDK 17")
            return path
    fail("не найден JDK 17. Установите его командой python tools/android/setup_toolchain.py или укажите --java-home. "
         "Проверено: " + "; ".join(seen or ["ничего"]))


def pick_sdk(args, state: dict) -> pathlib.Path:
    candidates = [args.sdk_dir, state.get("android_sdk_root"), os.environ.get("ANDROID_HOME"),
                  os.environ.get("ANDROID_SDK_ROOT"), HOME / "Android" / "Sdk"]
    if os.environ.get("LOCALAPPDATA"):
        candidates.append(pathlib.Path(os.environ["LOCALAPPDATA"]) / "Android" / "Sdk")
    candidates.append(HOME / "Library" / "Android" / "sdk")
    for c in candidates:
        if not c:
            continue
        path = pathlib.Path(c)
        if (path / "platforms" / PLATFORM / "android.jar").exists() and (path / "build-tools" / BUILD_TOOLS).exists():
            return path
    fail(f"не найден Android SDK с {PLATFORM} и build-tools {BUILD_TOOLS}. "
         "Установите их командой python tools/android/setup_toolchain.py или укажите --sdk-dir")


def gradle_version_of(launcher: pathlib.Path, env: dict) -> str | None:
    lib = launcher.resolve().parent.parent / "lib"
    if (lib / f"gradle-launcher-{GRADLE_VERSION}.jar").exists():
        return GRADLE_VERSION
    try:
        r = subprocess.run([str(launcher), "--version"], capture_output=True, text=True, encoding="utf-8",
                           errors="replace", env=env, timeout=300)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"^Gradle (\S+)", r.stdout, re.M)
    return m.group(1) if m else None


def pick_gradle(args, state: dict, env: dict) -> list[str]:
    wrapper = ANDROID / ("gradlew.bat" if os.name == "nt" else "gradlew")
    if not args.use_wrapper:
        candidates = [state.get("gradle_bin"), HOME / "Android" / "gradle" / f"gradle-{GRADLE_VERSION}" / "bin" / ("gradle" + BAT),
                      shutil.which("gradle")]
        for c in candidates:
            if c and pathlib.Path(c).exists():
                version = gradle_version_of(pathlib.Path(c), env)
                if version == GRADLE_VERSION:
                    return [str(c)]
                log(f"пропускаю Gradle {version or '?'} ({c}): нужен {GRADLE_VERSION}")
        if args.no_wrapper:
            fail(f"не найден Gradle {GRADLE_VERSION}; уберите --no-wrapper, чтобы собрать обёрткой android/gradlew")
    if not wrapper.exists():
        fail("нет обёртки android/gradlew и установленного Gradle 8.7: запустите python tools/android/setup_toolchain.py")
    if os.name != "nt":
        return ["sh", str(wrapper)]  # sh: не зависит от бита исполнения после git clone
    return [str(wrapper)]


def tool_env(java_home: pathlib.Path, sdk: pathlib.Path) -> dict:
    env = dict(os.environ)
    env["JAVA_HOME"] = str(java_home)
    env["ANDROID_HOME"] = str(sdk)
    env["ANDROID_SDK_ROOT"] = str(sdk)
    env["PATH"] = str(java_home / "bin") + os.pathsep + env.get("PATH", "")
    return env


def run(cmd: list[str], env: dict, cwd: pathlib.Path) -> None:
    log("запуск: " + " ".join(cmd))
    try:
        result = subprocess.run(cmd, env=env, cwd=cwd)
    except OSError as e:
        fail(f"не удалось запустить {cmd[0]}: {e}")
    if result.returncode != 0:
        fail(f"команда завершилась с кодом {result.returncode}: {' '.join(cmd)}")


def capture(cmd: list[str], env: dict) -> tuple[int, str]:
    try:
        r = subprocess.run(cmd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, str(e)
    return r.returncode, r.stdout + r.stderr


# ----------------------------------------------------------------------------------------------
# Проверка APK
# ----------------------------------------------------------------------------------------------

class Checks:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.warnings: list[str] = []

    def ok(self, cond: bool, message: str, warn: bool = False) -> bool:
        print(f"  [{'ok' if cond else ('??' if warn else '!!')}] {message}", flush=True)
        if not cond:
            (self.warnings if warn else self.errors).append(message)
        return cond


def parse_xmltree(text: str) -> list[dict]:
    """Разбор вывода aapt2 dump xmltree: список элементов {tag, depth, attrs, parent}."""
    elements: list[dict] = []
    stack: list[dict] = []
    for line in text.splitlines():
        m = re.match(r"^(\s*)E: (\S+)", line)
        if m:
            depth = len(m.group(1))
            while stack and stack[-1]["depth"] >= depth:
                stack.pop()
            el = {"tag": m.group(2), "depth": depth, "attrs": {}, "parent": stack[-1] if stack else None}
            elements.append(el)
            stack.append(el)
            continue
        m = re.match(r"^\s*A: (?:http://schemas\.android\.com/apk/res/android:)?([\w:]+)(?:\(0x[0-9a-f]+\))?=(.*)$", line)
        if m and stack:
            value = m.group(2).strip()
            value = re.sub(r'\s*\(Raw: .*\)$', "", value)
            if len(value) >= 2 and value[0] == value[-1] == '"':
                value = value[1:-1]
            stack[-1]["attrs"][m.group(1)] = value
    return elements


def verify_apk(apk: pathlib.Path, sdk: pathlib.Path, env: dict, debug: bool, expect_demo_key: bool,
               compare_web: bool) -> Checks:
    checks = Checks()
    build_tools = sdk / "build-tools" / BUILD_TOOLS
    aapt2 = build_tools / ("aapt2" + EXE)
    apksigner = build_tools / ("apksigner" + BAT)
    zipalign = build_tools / ("zipalign" + EXE)
    package = PACKAGE + (".debug" if debug else "")
    size = apk.stat().st_size
    print(f"Проверка {apk} ({size} байт, SHA-256 {sha256(apk)})")

    # Содержимое архива
    with zipfile.ZipFile(apk) as z:
        names = set(z.namelist())
        checks.ok({"AndroidManifest.xml", "classes.dex", "resources.arsc", "assets/www/index.html"} <= names,
                  "в APK есть manifest, код, ресурсы и веб-часть assets/www/index.html")
        checks.ok(not any(n.startswith("lib/") for n in names), "нет нативных библиотек (lib/)")
        extra = sorted(n for n in names if not APK_ENTRY.fullmatch(n))
        checks.ok(not extra, "в архиве нет лишних файлов: только код, manifest, ресурсы, assets/www/index.html и META-INF"
                  if not extra else f"лишние файлы в APK: {extra[:8]}")
        web_info = z.getinfo("assets/www/index.html") if "assets/www/index.html" in names else None
        web = z.read("assets/www/index.html") if web_info else b""
        dex = b"".join(z.read(n) for n in names if re.fullmatch(r"classes\d*\.dex", n))
    checks.ok(size <= MAX_APK_BYTES, f"размер APK {size / 1e6:.2f} МБ (предел {MAX_APK_BYTES / 1e6:.0f} МБ)")
    checks.ok(len(web) > 10_000 and b"<html" in web[:4096].lower(),
              f"веб-часть в APK: {len(web)} байт" + (f", в архиве сжата до {web_info.compress_size} байт" if web_info else ""))
    if WEB_APP.exists():
        same, note = same_web(web, WEB_APP.read_bytes())
        checks.ok(same, ("assets/www/index.html совпадает с app/index.html" + (f" по содержимому: {note}" if note else ""))
                  if same else "assets/www/index.html отличается от текущего app/index.html (APK собран из другой версии)",
                  warn=not compare_web)
        checks.ok(b"\r" not in web, "в веб-части APK переводы строк LF, как в репозитории", warn=not compare_web)
    for needle, what in [(b"Lru/kaizen/fincalendar/NativeBridge;", "класс моста NativeBridge"),
                         (b"Landroid/webkit/JavascriptInterface;", "аннотации @JavascriptInterface"),
                         (b"openBankApps", "метод openBankApps"), (b"FinNative", "имя объекта FinNative"),
                         (b"appassets.androidplatform.net", "адрес страницы оболочки")]:
        checks.ok(needle in dex, f"в коде приложения (classes.dex): {what}")
    checks.ok(b"statement.pdf" in dex and b"statement.csv" in dex,
              "в коде приложения: странице передаётся только имя statement.pdf или statement.csv, не исходное имя файла")
    checks.ok(b"android.intent.category.BROWSABLE" not in dex,
              "в коде приложения нет передачи адресов внешнему браузеру (CATEGORY_BROWSABLE)")

    # Пакет и manifest
    code, badging = capture([str(aapt2), "dump", "badging", str(apk)], env)
    if checks.ok(code == 0, "aapt2 dump badging"):
        m = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", badging)
        checks.ok(bool(m) and m.group(1) == package, f"пакет {package}")
        checks.ok(bool(m) and m.group(2) == VERSION_CODE and m.group(3).startswith(VERSION),
                  f"версия {VERSION} (код {VERSION_CODE}): {m.group(3) if m else '?'}")
        checks.ok("sdkVersion:'26'" in badging and "targetSdkVersion:'34'" in badging, "minSdk 26, targetSdk 34")
        checks.ok("application-label:'Финкалендарь'" in badging, "название «Финкалендарь»")
        perms = re.findall(r"uses-permission(?:-sdk-23)?: name='([^']+)'", badging)
        checks.ok(not perms, "ни одного разрешения (нет INTERNET)" if not perms else f"разрешения: {perms}")
        checks.ok(("application-debuggable" in badging) == debug,
                  "отладка в release выключена" if not debug else "отладочная сборка помечена debuggable")
    code, tree_text = capture([str(aapt2), "dump", "xmltree", "--file", "AndroidManifest.xml", str(apk)], env)
    if checks.ok(code == 0, "aapt2 dump xmltree AndroidManifest.xml"):
        elements = parse_xmltree(tree_text)
        app = next((e for e in elements if e["tag"] == "application"), None)
        attrs = app["attrs"] if app else {}
        checks.ok(attrs.get("allowBackup") == "false", "allowBackup=false")
        checks.ok(attrs.get("usesCleartextTraffic") == "false", "usesCleartextTraffic=false")
        checks.ok("dataExtractionRules" in attrs, "правила dataExtractionRules (Android 12+: без резервных копий и переноса)")
        components = [e for e in elements if e["tag"] in ("activity", "activity-alias", "service", "receiver", "provider")]
        exported = [e["attrs"].get("name") for e in components if e["attrs"].get("exported") == "true"]
        checks.ok(exported == [PACKAGE + ".MainActivity"], f"наружу открыта только MainActivity: {exported}")
        main_activity = next((e for e in components if e["attrs"].get("name") == PACKAGE + ".MainActivity"), None)
        affinity = main_activity["attrs"].get("taskAffinity") if main_activity else None
        checks.ok(affinity == "", "у MainActivity taskAffinity=\"\" — защита от подмены задачи (StrandHogg)"
                  if affinity == "" else f"у MainActivity нет taskAffinity=\"\": {affinity!r}")
        checks.ok(not any(e["tag"] in ("service", "receiver", "provider") for e in components),
                  "нет служб, приёмников и провайдеров данных")
        mimes = {e["attrs"].get("mimeType") for e in elements if e["tag"] == "data" and e["attrs"].get("mimeType")}
        checks.ok(mimes == check_shell.STATEMENT_TYPES, f"приём выписок: {sorted(mimes)}")
        actions = {e["attrs"].get("name") for e in elements if e["tag"] == "action"}
        checks.ok({"android.intent.action.SEND", "android.intent.action.VIEW", "android.intent.action.MAIN"} <= actions,
                  "фильтры MAIN, SEND и VIEW")

    # Подпись и выравнивание
    code, signer = capture([str(apksigner), "verify", "--verbose", "--print-certs", str(apk)], env)
    checks.ok(code == 0 and "Verified using v2 scheme (APK Signature Scheme v2): true" in signer,
              "подпись APK Signature Scheme v2 проверена (apksigner)")
    m = re.search(r"Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})", signer)
    digest = m.group(1) if m else "?"
    demo = check_shell.demo_key_digests()[0]
    if debug:
        checks.ok(bool(m), f"отладочная подпись: {digest}")
    elif expect_demo_key:
        checks.ok(bool(demo) and digest == demo, f"подписан демо-ключом android/keystore/fincalendar-demo.p12: {digest}"
                  + ("" if demo else " (нет отпечатка в android/keystore/fincalendar-demo.cert-sha256.txt)"))
    else:
        checks.ok(bool(m) and digest != demo, f"подписан продакшен-ключом: {digest}")
    dn = re.search(r"Signer #1 certificate DN: (.+)", signer)
    checks.ok(not debug and bool(dn) and "Android Debug" not in dn.group(1) or debug,
              f"сертификат: {dn.group(1).strip() if dn else '?'}")
    code, _ = capture([str(zipalign), "-c", "-p", "4", str(apk)], env)
    checks.ok(code == 0, "zipalign: архив выровнен")
    return checks


def web_in_apk(apk: pathlib.Path) -> bytes | None:
    try:
        with zipfile.ZipFile(apk) as z:
            return z.read("assets/www/index.html")
    except (OSError, KeyError, zipfile.BadZipFile):
        return None


def check_fresh(apk: pathlib.Path) -> int:
    """APK собран из текущего app/index.html? Без JDK и Android SDK: сравнивается веб-часть; различие только
    в переводах строк (клон с core.autocrlf=true) отставанием не считается."""
    if not apk.exists():
        print(f"нет файла {apk}: соберите APK командой npm run android")
        return 1
    web = web_in_apk(apk)
    if web is None:
        print(f"в {apk} нет assets/www/index.html")
        return 1
    if not WEB_APP.exists():
        print("нет app/index.html: соберите веб-часть командой npm run build")
        return 1
    repo = WEB_APP.read_bytes()
    apk_sha, web_sha = hashlib.sha256(web).hexdigest(), hashlib.sha256(repo).hexdigest()
    same, note = same_web(web, repo)
    if same and not note:
        print(f"{apk.name} собран из текущего app/index.html (SHA-256 {web_sha})")
        return 0
    if same:
        print(f"{apk.name} собран из текущего app/index.html: {note}. SHA-256 веб-части в APK {apk_sha}, "
              f"app/index.html {web_sha}, с переводами строк LF — {hashlib.sha256(lf(repo)).hexdigest()}")
        return 0
    print(f"{apk.name} отстал от app/index.html: в APK веб-часть с SHA-256 {apk_sha}, в репозитории — {web_sha}. "
          "Пересоберите APK: npm run android")
    return 1


def web_build_needed(node: str) -> bool:
    """node app/build.mjs --check: True — app/index.html устарел или проверка не прошла (тогда сборка покажет ошибку)."""
    try:
        r = subprocess.run([node, str(ROOT / "app" / "build.mjs"), "--check"], cwd=ROOT, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=600)
    except (OSError, subprocess.TimeoutExpired):
        return True
    return r.returncode != 0


def find_merged_manifest(variant: str) -> pathlib.Path | None:
    base = ANDROID / "app" / "build" / "intermediates"
    for folder in ("merged_manifests", "merged_manifest", "packaged_manifests"):
        found = sorted((base / folder / variant).rglob("AndroidManifest.xml")) if (base / folder / variant).exists() else []
        if found:
            return found[0]
    return None


# ----------------------------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description="Сборка и проверка APK Финкалендаря.")
    parser.add_argument("--debug", action="store_true", help="отладочная сборка (assembleDebug)")
    parser.add_argument("--skip-web-build", action="store_true", help="не запускать node app/build.mjs")
    parser.add_argument("--use-wrapper", action="store_true", help="собирать только обёрткой android/gradlew")
    parser.add_argument("--no-wrapper", action="store_true", help="собирать только установленным Gradle 8.7")
    parser.add_argument("--secure-screen", action="store_true", help="запрет снимков и записи экрана (FLAG_SECURE)")
    parser.add_argument("--clean", action="store_true",
                        help="очистить результаты прошлой сборки (нужно после переименования папок ресурсов)")
    parser.add_argument("--verify-only", nargs="?", const="", metavar="APK", help="только проверить готовый APK")
    parser.add_argument("--check-fresh", nargs="?", const="", metavar="APK",
                        help="только сверить веб-часть в APK с app/index.html (без JDK и SDK); код 1 — APK отстал")
    parser.add_argument("--java-home", type=pathlib.Path, help="папка JDK 17")
    parser.add_argument("--sdk-dir", type=pathlib.Path, help="папка Android SDK")
    parser.add_argument("--state-dir", type=pathlib.Path,
                        default=pathlib.Path(os.environ.get("FINCAL_STATE_DIR") or DEFAULT_STATE_DIR),
                        help="папка с android-toolchain.json (по умолчанию android/.toolchain)")
    parser.add_argument("--out", type=pathlib.Path, default=RELEASE_DIR, help="куда положить APK (по умолчанию release/)")
    parser.add_argument("--gradle-arg", action="append", default=[], help="дополнительный аргумент Gradle (можно несколько)")
    args = parser.parse_args()
    if args.use_wrapper and args.no_wrapper:
        fail("--use-wrapper и --no-wrapper вместе не используются")
    if args.check_fresh is not None:
        apk_name = f"Finkalendar-{VERSION}{'-debug' if args.debug else ''}.apk"
        return check_fresh(pathlib.Path(args.check_fresh) if args.check_fresh else args.out / apk_name)

    state = load_state(args.state_dir.expanduser().resolve())
    java_home = pick_java(args, state)
    sdk = pick_sdk(args, state)
    env = tool_env(java_home, sdk)
    variant = "debug" if args.debug else "release"
    name = f"Finkalendar-{VERSION}{'-debug' if args.debug else ''}.apk"
    production = bool(os.environ.get("FINCAL_RELEASE_KEYSTORE")) and not args.debug
    log(f"JDK: {java_home}; Android SDK: {sdk}")

    if args.verify_only is not None:
        apk = pathlib.Path(args.verify_only) if args.verify_only else args.out / name
        if not apk.exists():
            fail(f"нет файла {apk}")
        checks = verify_apk(apk.resolve(), sdk, env, args.debug, not production, compare_web=False)
    else:
        if not args.skip_web_build:
            node = shutil.which("node")
            if not node:
                fail("не найден Node.js 18+ для сборки app/index.html; установите его или запустите с --skip-web-build")
            if web_build_needed(node):
                run([node, str(ROOT / "app" / "build.mjs")], env, ROOT)
            elif WEB_APP.exists() and b"\r" in WEB_APP.read_bytes():
                # build.mjs --check не видит разницы в переводах строк, а в APK должны идти байты с LF
                log("app/index.html совпадает с исходниками, но с переводами строк CRLF (клон с core.autocrlf=true) — "
                    "пересобираю его, чтобы в APK шли байты с LF")
                run([node, str(ROOT / "app" / "build.mjs")], env, ROOT)
            else:
                log("app/index.html совпадает с исходниками app/src (node app/build.mjs --check) — пересборка не нужна")
        if not WEB_APP.exists() or WEB_APP.stat().st_size == 0:
            fail("нет app/index.html: соберите веб-часть командой node app/build.mjs")
        if b"\r" in WEB_APP.read_bytes():
            # --skip-web-build: содержимое не трогаем, меняем только переводы строк — те же байты, что пишет build.mjs
            WEB_APP.write_bytes(lf(WEB_APP.read_bytes()))
            log("в app/index.html были переводы строк CRLF (клон с core.autocrlf=true): приведены к LF, содержимое "
                "не менялось — в APK идут байты с LF")
        log(f"веб-часть: app/index.html, {WEB_APP.stat().st_size} байт, SHA-256 {sha256(WEB_APP)}")
        gradle = pick_gradle(args, state, env)
        task = f":app:assemble{variant.capitalize()}"
        extra = list(args.gradle_arg) + (["-Pfincal.secureScreen=true"] if args.secure_screen else [])
        run(gradle + ["--no-daemon", "--console=plain"] + (["clean"] if args.clean else []) + [task] + extra, env, ANDROID)
        built = ANDROID / "app" / "build" / "outputs" / "apk" / variant / f"app-{variant}.apk"
        if not built.exists():
            fail(f"Gradle не создал {built}")
        args.out.mkdir(parents=True, exist_ok=True)
        apk = args.out / name
        shutil.copyfile(built, apk)
        # Перевод строки — LF на любой системе: файл проверяется командой sha256sum -c и в Linux
        with open(args.out / (name + ".sha256"), "w", encoding="utf-8", newline="\n") as f:
            f.write(f"{sha256(apk)}  {name}\n")
        log(f"APK: {apk}")
        checks = verify_apk(apk, sdk, env, args.debug, not production, compare_web=True)
        merged = find_merged_manifest(variant)
        if merged:
            report = check_shell.Report()
            check_shell.check_manifest(report, ET.parse(merged), "итоговый manifest", merged=True, release=not args.debug,
                                       package=PACKAGE + (".debug" if args.debug else ""))
            checks.ok(not report.errors, f"итоговый manifest сборки по правилам check_shell.py ({report.passed} проверок)"
                      + ("" if not report.errors else ": " + "; ".join(report.errors)))
        else:
            checks.ok(False, "итоговый manifest сборки не найден — проверен только manifest из APK", warn=True)

    print(f"Итог: ошибок {len(checks.errors)}, предупреждений {len(checks.warnings)}")
    return 1 if checks.errors else 0


if __name__ == "__main__":
    sys.exit(main())
