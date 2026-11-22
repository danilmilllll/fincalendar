#!/usr/bin/env python3
"""Инструменты сборки Android-приложения Финкалендаря: JDK 17, Android SDK, Gradle 8.7 и обёртка Gradle.

Откуда и что скачивается (только официальные адреса, каждая загрузка сверяется с контрольной суммой):
  JDK 17 (Eclipse Temurin)     api.adoptium.net → github.com              SHA-256 из ответа Adoptium API
  Android command-line tools   dl.google.com/android/repository           SHA-1 из каталога repository2-3.xml
  platforms;android-34,        устанавливает инструмент SDK (android sdk или sdkmanager), он сам сверяет суммы
  build-tools;34.0.0 (+ platform-tools по ключу --with-platform-tools)
  Gradle 8.7                   services.gradle.org                        SHA-256 закреплена в скрипте

Лицензия. Установка компонентов Android SDK означает принятие лицензии Android SDK
(https://developer.android.com/studio/terms). Скрипт не принимает её сам по себе и ничего не скачивает без согласия:
  * в терминале он показывает, что и откуда будет скачано, и ждёт ответа «да»;
  * для установки без терминала (сервер сборки) согласие владельца проекта записывается в файл
    consent-android-sdk.txt в папке состояния (или указывается ключом --consent-file).
Уже установленные компоненты не скачиваются повторно — повторный запуск только проверяет их.

Куда ставится (всё меняется ключами):
  JDK            ~/.jdks/temurin-17
  Android SDK    $ANDROID_HOME или ~/Android/Sdk
  Gradle         ~/Android/gradle/gradle-8.7
  загрузки       ~/Android/_downloads
  состояние      android/.toolchain/android-toolchain.json — пути к инструментам для build_apk.py

Обёртка Gradle (android/gradlew, android/gradle/wrapper/*) создаётся установленным Gradle во временной папке
и проверяется по официальной контрольной сумме gradle-wrapper.jar.

Примеры:
  python tools/android/setup_toolchain.py --check      # что установлено (без сети)
  python tools/android/setup_toolchain.py --dry-run    # что и откуда будет скачано (без сети)
  python tools/android/setup_toolchain.py              # установка (спросит согласие)
Коды выхода: 0 — готово, 1 — ошибка, 2 — нет согласия, 3 — (--check) установлено не всё.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import pathlib
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
ANDROID = ROOT / "android"
HOME = pathlib.Path.home()
DEFAULT_STATE_DIR = ANDROID / ".toolchain"
STATE_FILE = "android-toolchain.json"
CONSENT_FILE = "consent-android-sdk.txt"
LICENSE_URL = "https://developer.android.com/studio/terms"

JDK_FEATURE = "17"
GRADLE_VERSION = "8.7"
GRADLE_DIST_SHA256 = "544c35d6bd849ae8a5ed0bcea39ba677dc40f49df7d1835561582da2009b961d"
GRADLE_WRAPPER_JAR_SHA256 = "cb0da6751c2b753a16ac168bb354870ebb1e162e9083f116729cec9c781156b8"
GRADLE_URL = f"https://services.gradle.org/distributions/gradle-{GRADLE_VERSION}-bin.zip"
ADOPTIUM_API = ("https://api.adoptium.net/v3/assets/latest/" + JDK_FEATURE
                + "/hotspot?architecture={arch}&image_type=jdk&os={os}&vendor=eclipse")
SDK_REPOSITORY = "https://dl.google.com/android/repository/"
SDK_CATALOG = SDK_REPOSITORY + "repository2-3.xml"
SDK_PACKAGES = ["platforms;android-34", "build-tools;34.0.0"]
OPTIONAL_PACKAGES = ["platform-tools"]

# Загрузка и перенаправления — только на эти адреса и только по https
ALLOWED_HOSTS = {
    "api.adoptium.net", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com",
    "dl.google.com", "services.gradle.org", "downloads.gradle.org", "downloads.gradle-dn.com",
}
USER_AGENT = "fincalendar-toolchain-setup/3.0"
EXE = ".exe" if os.name == "nt" else ""
BAT = ".bat" if os.name == "nt" else ""


def log(message: str) -> None:
    print(time.strftime("%H:%M:%S"), message, flush=True)


def fail(message: str, code: int = 1):
    print(f"ошибка: {message}", file=sys.stderr, flush=True)
    raise SystemExit(code)


# ----------------------------------------------------------------------------------------------
# Окружение
# ----------------------------------------------------------------------------------------------

def host() -> tuple[str, str, str]:
    """(ОС для Adoptium, ОС для каталога SDK, архитектура)."""
    system = platform.system().lower()
    machine = platform.machine().lower()
    if machine in ("amd64", "x86_64", "x64"):
        arch = "x64"
    elif machine in ("arm64", "aarch64"):
        arch = "aarch64"
    else:
        fail(f"архитектура {machine} не поддерживается (нужна x64 или arm64)")
    if system.startswith("win"):
        return "windows", "windows", arch
    if system == "darwin":
        return "mac", "macosx", arch
    if system == "linux":
        return "linux", "linux", arch
    fail(f"операционная система {system} не поддерживается")


def to_posix(path: pathlib.Path) -> str:
    """Путь для bash: C:\\Users\\X → /c/Users/X на Windows (Git Bash)."""
    text = str(path)
    if os.name == "nt" and re.match(r"^[A-Za-z]:\\", text):
        return "/" + text[0].lower() + text[2:].replace("\\", "/")
    return text


def tool_env(java_home: pathlib.Path | None, sdk: pathlib.Path | None) -> dict[str, str]:
    env = dict(os.environ)
    if java_home:
        env["JAVA_HOME"] = str(java_home)
        env["PATH"] = str(java_home / "bin") + os.pathsep + env.get("PATH", "")
    if sdk:
        env["ANDROID_HOME"] = str(sdk)
        env["ANDROID_SDK_ROOT"] = str(sdk)
    return env


def run(cmd: list[str], env: dict[str, str], cwd: pathlib.Path | None = None, stdin_text: str | None = None) -> None:
    log("запуск: " + " ".join(cmd))
    try:
        result = subprocess.run(cmd, env=env, cwd=cwd, input=stdin_text, text=True if stdin_text is not None else None)
    except OSError as e:
        fail(f"не удалось запустить {cmd[0]}: {e}")
    if result.returncode != 0:
        fail(f"команда завершилась с кодом {result.returncode}: {' '.join(cmd)}")


# ----------------------------------------------------------------------------------------------
# Что уже установлено
# ----------------------------------------------------------------------------------------------

def find_java_home(jdk_dir: pathlib.Path) -> pathlib.Path | None:
    for candidate in (jdk_dir, jdk_dir / "Contents" / "Home"):
        if (candidate / "bin" / ("java" + EXE)).exists():
            return candidate
    return None


def java_version(java_home: pathlib.Path | None) -> str | None:
    if java_home is None:
        return None
    try:
        r = subprocess.run([str(java_home / "bin" / ("java" + EXE)), "-version"], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=120)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r'version "([^"]+)"', r.stderr + r.stdout)
    return m.group(1) if m else None


def sdk_tool(sdk: pathlib.Path) -> tuple[str, pathlib.Path] | None:
    """Инструмент установки пакетов SDK: новый Android CLI (android sdk) или sdkmanager."""
    bin_dir = sdk / "cmdline-tools" / "latest" / "bin"
    android_cli = bin_dir / ("android" + EXE)
    sdkmanager = bin_dir / ("sdkmanager" + BAT)
    if android_cli.exists():
        return "android", android_cli
    if sdkmanager.exists():
        return "sdkmanager", sdkmanager
    return None


def sdk_packages(sdk: pathlib.Path) -> dict[str, bool]:
    return {
        "platforms;android-34": (sdk / "platforms" / "android-34" / "android.jar").exists(),
        "build-tools;34.0.0": (sdk / "build-tools" / "34.0.0" / ("aapt2" + EXE)).exists(),
        "platform-tools": (sdk / "platform-tools" / ("adb" + EXE)).exists(),
    }


def gradle_ok(gradle_home: pathlib.Path) -> bool:
    return ((gradle_home / "bin" / ("gradle" + BAT)).exists()
            and (gradle_home / "lib" / f"gradle-launcher-{GRADLE_VERSION}.jar").exists())


def detect(args) -> dict:
    java_home = find_java_home(args.jdk_dir)
    version = java_version(java_home)
    gradle_home = args.gradle_dir / f"gradle-{GRADLE_VERSION}"
    packages = sdk_packages(args.sdk_dir)
    return {
        "java_home": java_home,
        "java_version": version,
        "jdk": bool(version and version.split(".")[0] == JDK_FEATURE),
        "sdk_tool": sdk_tool(args.sdk_dir),
        "packages": packages,
        "license": (args.sdk_dir / "licenses" / "android-sdk-license").exists(),
        "gradle_home": gradle_home,
        "gradle": gradle_ok(gradle_home),
        "wrapper": wrapper_ok(),
    }


def wrapper_ok() -> bool:
    props = ANDROID / "gradle" / "wrapper" / "gradle-wrapper.properties"
    jar = ANDROID / "gradle" / "wrapper" / "gradle-wrapper.jar"
    if not (props.exists() and jar.exists() and (ANDROID / "gradlew").exists() and (ANDROID / "gradlew.bat").exists()):
        return False
    text = props.read_text(encoding="utf-8")
    return (f"gradle-{GRADLE_VERSION}-bin.zip" in text and GRADLE_DIST_SHA256 in text
            and digest(jar, "sha256") == GRADLE_WRAPPER_JAR_SHA256)


def needed_packages(args, status: dict) -> list[str]:
    wanted = SDK_PACKAGES + (OPTIONAL_PACKAGES if args.with_platform_tools else [])
    return [p for p in wanted if not status["packages"].get(p)]


def print_status(args, status: dict) -> bool:
    def line(ok: bool | None, name: str, detail: str) -> None:
        mark = "готово" if ok else ("  —   " if ok is None else "нет   ")
        print(f"  [{mark}] {name}: {detail}")

    print("Инструменты сборки Android:")
    line(status["jdk"], f"JDK {JDK_FEATURE}", f"{status['java_home'] or args.jdk_dir} {status['java_version'] or ''}".strip())
    tool = status["sdk_tool"]
    line(tool is not None, "Android command-line tools", str(tool[1]) if tool else str(args.sdk_dir / "cmdline-tools" / "latest"))
    for name in SDK_PACKAGES + OPTIONAL_PACKAGES:
        optional = name in OPTIONAL_PACKAGES
        ok = status["packages"][name]
        if optional and not ok and not args.with_platform_tools:
            line(None, name, "по желанию (--with-platform-tools), нужен для adb install")
        else:
            line(ok, name, str(args.sdk_dir))
    line(status["license"], "лицензия Android SDK", "принята" if status["license"] else "не принята")
    line(status["gradle"], f"Gradle {GRADLE_VERSION}", str(status["gradle_home"]))
    line(status["wrapper"], "обёртка Gradle", str(ANDROID / "gradlew"))
    return (status["jdk"] and tool is not None and not needed_packages(args, status)
            and status["gradle"] and (status["wrapper"] or args.no_wrapper))


def plan(args, status: dict, os_name: str, sdk_os: str, arch: str) -> list[str]:
    items = []
    if not status["jdk"]:
        items.append(f"JDK {JDK_FEATURE} (Eclipse Temurin, около 190 МБ): "
                     f"{ADOPTIUM_API.format(arch=arch, os=os_name)} → {args.jdk_dir}")
    if status["sdk_tool"] is None:
        items.append(f"Android command-line tools (около 150 МБ): {SDK_CATALOG} (cmdline-tools;latest, {sdk_os}) "
                     f"→ {args.sdk_dir / 'cmdline-tools' / 'latest'}")
    packages = needed_packages(args, status)
    if packages:
        items.append(f"пакеты Android SDK (около 120 МБ): {', '.join(packages)} → {args.sdk_dir} "
                     f"— принимается лицензия Android SDK: {LICENSE_URL}")
    if not status["gradle"]:
        items.append(f"Gradle {GRADLE_VERSION} (около 135 МБ): {GRADLE_URL} → {status['gradle_home']}")
    return items


# ----------------------------------------------------------------------------------------------
# Загрузка и распаковка
# ----------------------------------------------------------------------------------------------

def check_url(url: str) -> None:
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or (parts.hostname or "").lower() not in ALLOWED_HOSTS:
        fail(f"адрес вне списка официальных источников: {url}")


class _CheckedRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


OPENER = urllib.request.build_opener(_CheckedRedirects())


def fetch_bytes(url: str, limit: int = 32 << 20) -> bytes:
    check_url(url)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with OPENER.open(request, timeout=120) as response:
            data = response.read(limit + 1)
    except (urllib.error.URLError, OSError) as e:
        fail(f"не удалось загрузить {url}: {e}")
    if len(data) > limit:
        fail(f"слишком большой ответ: {url}")
    return data


def digest(path: pathlib.Path, algo: str) -> str:
    h = hashlib.new(algo)
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url: str, dest: pathlib.Path, algo: str, expected: str) -> pathlib.Path:
    check_url(url)
    expected = expected.strip().lower()
    if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", expected):
        fail(f"некорректная контрольная сумма для {url}: {expected}")
    if dest.exists() and digest(dest, algo) == expected:
        log(f"уже скачан и проверен: {dest.name}")
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    started = time.time()
    try:
        with OPENER.open(request, timeout=300) as response, open(tmp, "wb") as out:
            total = int(response.headers.get("Content-Length") or 0)
            done, mark = 0, 0.1
            while True:
                chunk = response.read(1 << 20)
                if not chunk:
                    break
                out.write(chunk)
                done += len(chunk)
                if total and done / total >= mark:
                    log(f"  {dest.name}: {int(done * 100 / total)} %")
                    mark += 0.1
    except (urllib.error.URLError, OSError) as e:
        tmp.unlink(missing_ok=True)
        fail(f"не удалось скачать {url}: {e}")
    got = digest(tmp, algo)
    if got != expected:
        tmp.unlink(missing_ok=True)
        fail(f"контрольная сумма {algo} не совпала для {dest.name}: получено {got}, ожидалось {expected}")
    tmp.replace(dest)
    log(f"скачан и проверен ({algo}): {dest.name}, {dest.stat().st_size / 1e6:.0f} МБ за {time.time() - started:.0f} с")
    return dest


def _inside(base: pathlib.Path, target: pathlib.Path) -> bool:
    try:
        target.resolve().relative_to(base.resolve())
        return True
    except ValueError:
        return False


def extract(archive: pathlib.Path, target: pathlib.Path) -> None:
    """Распаковывает архив с одной корневой папкой так, что её содержимое оказывается в target."""
    target.parent.mkdir(parents=True, exist_ok=True)
    staging = pathlib.Path(tempfile.mkdtemp(prefix=".unpack-", dir=target.parent))
    try:
        if archive.name.endswith(".zip"):
            with zipfile.ZipFile(archive) as z:
                for info in z.infolist():
                    if not _inside(staging, staging / info.filename):
                        fail(f"подозрительный путь в архиве {archive.name}: {info.filename}")
                    z.extract(info, staging)
                    mode = (info.external_attr >> 16) & 0o777
                    if os.name != "nt" and mode and not info.is_dir():
                        os.chmod(staging / info.filename, mode)
        elif archive.name.endswith((".tar.gz", ".tgz")):
            with tarfile.open(archive, "r:gz") as t:
                if hasattr(tarfile, "data_filter"):
                    t.extractall(staging, filter="data")
                else:
                    for member in t.getmembers():
                        if (not _inside(staging, staging / member.name) or member.isdev()
                                or (member.issym() and os.path.isabs(member.linkname))):
                            fail(f"подозрительный элемент в архиве {archive.name}: {member.name}")
                    t.extractall(staging)
        else:
            fail(f"неизвестный формат архива: {archive.name}")
        entries = list(staging.iterdir())
        source = entries[0] if len(entries) == 1 and entries[0].is_dir() else staging
        if target.exists():
            shutil.rmtree(target)
        shutil.move(str(source), str(target))
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    if os.name != "nt":
        for bin_dir in target.rglob("bin"):
            if bin_dir.is_dir():
                for f in bin_dir.iterdir():
                    if f.is_file():
                        f.chmod(f.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


# ----------------------------------------------------------------------------------------------
# Установка
# ----------------------------------------------------------------------------------------------

def install_jdk(args, os_name: str, arch: str) -> None:
    url = ADOPTIUM_API.format(arch=arch, os=os_name)
    try:
        releases = json.loads(fetch_bytes(url))
        package = releases[0]["binary"]["package"]
        link, checksum, name = package["link"], package["checksum"], package["name"]
    except (ValueError, KeyError, IndexError, TypeError) as e:
        fail(f"неожиданный ответ Adoptium API: {e}")
    if not name.endswith((".zip", ".tar.gz")):
        fail(f"неожиданный формат пакета JDK: {name}")
    archive = download(link, args.downloads / name, "sha256", checksum)
    extract(archive, args.jdk_dir)
    log(f"JDK установлен: {args.jdk_dir} ({releases[0].get('release_name', '')})")


def _local(element: ET.Element) -> str:
    """Имя тега без пространства имён."""
    return element.tag.rsplit("}", 1)[-1]


def install_cmdline_tools(args, sdk_os: str, arch: str) -> None:
    catalog = ET.fromstring(fetch_bytes(SDK_CATALOG))
    local = _local
    found = None
    for package in catalog.iter():
        if local(package) != "remotePackage" or package.get("path") != "cmdline-tools;latest":
            continue
        channel = next((c for c in package if local(c) == "channelRef"), None)
        if channel is not None and channel.get("ref") not in (None, "channel-0"):
            continue
        for archive in package.iter():
            if local(archive) != "archive":
                continue
            fields = {local(x): (x.text or "").strip() for x in archive.iter()}
            if fields.get("host-os") != sdk_os:
                continue
            if fields.get("host-arch") and fields["host-arch"] != arch:
                continue
            complete = next(x for x in archive.iter() if local(x) == "complete")
            url = next(x.text.strip() for x in complete.iter() if local(x) == "url")
            checksum = next(x for x in complete.iter() if local(x) == "checksum")
            found = (url, checksum.get("type", "sha1"), checksum.text.strip())
    if not found:
        fail(f"в каталоге {SDK_CATALOG} нет cmdline-tools;latest для {sdk_os}")
    url, algo, checksum = found
    archive = download(SDK_REPOSITORY + url, args.downloads / pathlib.Path(url).name, algo, checksum)
    extract(archive, args.sdk_dir / "cmdline-tools" / "latest")
    log(f"Android command-line tools установлены: {url}")


def install_sdk_packages(args, packages: list[str], java_home: pathlib.Path, consent_mode: str) -> None:
    tool = sdk_tool(args.sdk_dir)
    if tool is None:
        fail("нет инструмента установки пакетов SDK (cmdline-tools)")
    kind, path = tool
    env = tool_env(java_home, args.sdk_dir)
    # С согласием из файла ответ «да» на вопрос о лицензии даёт скрипт, в терминале — человек
    answers = "y\n" * 30 if consent_mode == "file" else None
    log(f"лицензия Android SDK: {LICENSE_URL}")
    if kind == "android":
        # Новый Android CLI; --no-metrics — без отправки статистики использования
        run([str(path), "--no-metrics", f"--sdk={args.sdk_dir}", "sdk", "install", *packages], env, stdin_text=answers)
    else:
        run([str(path), f"--sdk_root={args.sdk_dir}", "--licenses"], env, stdin_text=answers)
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8") as f:
            f.write("\n".join(packages) + "\n")  # список в файле: точка с запятой в именах не ломает cmd.exe
            package_file = f.name
        try:
            run([str(path), f"--sdk_root={args.sdk_dir}", f"--package_file={package_file}"], env, stdin_text=answers)
        finally:
            os.unlink(package_file)
    missing = [p for p, ok in sdk_packages(args.sdk_dir).items() if p in packages and not ok]
    if missing:
        fail(f"не установлены пакеты SDK: {', '.join(missing)}")
    log("пакеты Android SDK установлены: " + ", ".join(packages))


def install_gradle(args, gradle_home: pathlib.Path) -> None:
    published = fetch_bytes(GRADLE_URL + ".sha256", limit=1024).decode("ascii", "replace").strip()
    if published.lower() != GRADLE_DIST_SHA256:
        fail(f"опубликованная контрольная сумма Gradle {published} не совпадает с закреплённой {GRADLE_DIST_SHA256}")
    archive = download(GRADLE_URL, args.downloads / f"gradle-{GRADLE_VERSION}-bin.zip", "sha256", GRADLE_DIST_SHA256)
    extract(archive, gradle_home)
    log(f"Gradle установлен: {gradle_home}")


def generate_wrapper(gradle_home: pathlib.Path, java_home: pathlib.Path, force: bool) -> None:
    if wrapper_ok() and not force:
        log("обёртка Gradle уже на месте и проверена")
        return
    env = tool_env(java_home, None)
    with tempfile.TemporaryDirectory(prefix="fincal-wrapper-") as tmp_name:
        tmp = pathlib.Path(tmp_name)
        # Пустой проект: обёртка создаётся без настройки проекта android/ (без загрузки плагина сборки)
        (tmp / "settings.gradle").write_text("rootProject.name = 'wrapper'\n", encoding="utf-8")
        run([str(gradle_home / "bin" / ("gradle" + BAT)), "--no-daemon", "--console=plain", "-q", "wrapper",
             "--gradle-version", GRADLE_VERSION, "--distribution-type", "bin",
             "--gradle-distribution-sha256-sum", GRADLE_DIST_SHA256], env, cwd=tmp)
        jar = tmp / "gradle" / "wrapper" / "gradle-wrapper.jar"
        if not jar.exists() or digest(jar, "sha256") != GRADLE_WRAPPER_JAR_SHA256:
            fail("gradle-wrapper.jar не совпадает с официальной контрольной суммой Gradle 8.7")
        (ANDROID / "gradle" / "wrapper").mkdir(parents=True, exist_ok=True)
        for rel in ("gradlew", "gradlew.bat", "gradle/wrapper/gradle-wrapper.jar", "gradle/wrapper/gradle-wrapper.properties"):
            shutil.copyfile(tmp / rel, ANDROID / rel)
    gradlew = ANDROID / "gradlew"
    gradlew.write_bytes(gradlew.read_bytes().replace(b"\r\n", b"\n"))
    if os.name != "nt":
        gradlew.chmod(0o755)
    if not wrapper_ok():
        fail("обёртка Gradle создана, но не прошла проверку")
    log("обёртка Gradle создана: android/gradlew, android/gradle/wrapper/")


# ----------------------------------------------------------------------------------------------
# Согласие и состояние
# ----------------------------------------------------------------------------------------------

def obtain_consent(args, items: list[str]) -> str:
    """'file' — согласие владельца записано в файле, 'tty' — подтверждено в терминале."""
    flag = args.consent_file or (args.state_dir / CONSENT_FILE)
    if flag.exists() and flag.read_text(encoding="utf-8", errors="replace").strip():
        log(f"согласие на загрузку и лицензию Android SDK: {flag}")
        return "file"
    print("\nБудет скачано и установлено:")
    for item in items:
        print("  • " + item)
    print(f"\nУстановка пакетов Android SDK означает принятие лицензии Android SDK: {LICENSE_URL}")
    if not (sys.stdin.isatty() and sys.stdout.isatty()) or args.non_interactive:
        print(f"\nНет согласия: запустите скрипт в терминале и ответьте «да» или запишите согласие владельца проекта "
              f"в файл {flag}. Ничего не скачано.")
        raise SystemExit(2)
    answer = input("Скачать и установить, приняв лицензию Android SDK? Введите «да»: ").strip().lower()
    if answer not in ("да", "д", "yes", "y"):
        print("Отменено, ничего не скачано.")
        raise SystemExit(2)
    return "tty"


def write_state(args, status: dict) -> pathlib.Path:
    args.state_dir.mkdir(parents=True, exist_ok=True)
    path = args.state_dir / STATE_FILE
    data = {}
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            data = {}
    java_home = status["java_home"]
    gradle_home = status["gradle_home"]
    tool = status["sdk_tool"]
    installed = [p for p, ok in status["packages"].items() if ok]
    data.update({
        "java_home": str(java_home) if java_home else None,
        "android_sdk_root": str(args.sdk_dir),
        "gradle_home": str(gradle_home),
        "gradle_bin": str(gradle_home / "bin" / ("gradle" + BAT)),
        "sdk_tool": str(tool[1]) if tool else None,
        "components": installed + [f"gradle {GRADLE_VERSION}", f"jdk {status['java_version']}"],
        "licenses": "android-sdk-license принята" if status["license"] else "лицензия Android SDK не принята",
        "checked": datetime.date.today().isoformat(),
        "bash_env": (f'export JAVA_HOME="{to_posix(java_home)}"; export ANDROID_HOME="{to_posix(args.sdk_dir)}"; '
                     f'export ANDROID_SDK_ROOT="$ANDROID_HOME"; '
                     f'export PATH="$JAVA_HOME/bin:{to_posix(gradle_home / "bin")}:$PATH"') if java_home else None,
    })
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def main() -> int:
    default_sdk = pathlib.Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or HOME / "Android" / "Sdk")
    parser = argparse.ArgumentParser(description="Установка JDK 17, Android SDK и Gradle 8.7 для сборки APK Финкалендаря.")
    parser.add_argument("--jdk-dir", type=pathlib.Path, default=HOME / ".jdks" / "temurin-17", help="папка JDK 17")
    parser.add_argument("--sdk-dir", type=pathlib.Path, default=default_sdk, help="папка Android SDK")
    parser.add_argument("--gradle-dir", type=pathlib.Path, default=HOME / "Android" / "gradle", help="папка для Gradle")
    parser.add_argument("--downloads", type=pathlib.Path, default=HOME / "Android" / "_downloads", help="папка загрузок")
    parser.add_argument("--state-dir", type=pathlib.Path,
                        default=pathlib.Path(os.environ.get("FINCAL_STATE_DIR") or DEFAULT_STATE_DIR),
                        help="папка состояния: android-toolchain.json и файл согласия (по умолчанию android/.toolchain)")
    parser.add_argument("--consent-file", type=pathlib.Path, help="файл с согласием владельца проекта на лицензию Android SDK")
    parser.add_argument("--with-platform-tools", action="store_true", help="также установить platform-tools (adb)")
    parser.add_argument("--no-wrapper", action="store_true", help="не создавать обёртку Gradle в android/")
    parser.add_argument("--force-wrapper", action="store_true", help="пересоздать обёртку Gradle")
    parser.add_argument("--non-interactive", action="store_true", help="не спрашивать в терминале (только файл согласия)")
    parser.add_argument("--check", action="store_true", help="показать, что установлено, без сети")
    parser.add_argument("--dry-run", action="store_true", help="показать, что и откуда будет скачано, без сети")
    args = parser.parse_args()
    for name in ("jdk_dir", "sdk_dir", "gradle_dir", "downloads", "state_dir"):
        setattr(args, name, getattr(args, name).expanduser().resolve())
    if args.consent_file:
        args.consent_file = args.consent_file.expanduser().resolve()

    os_name, sdk_os, arch = host()
    status = detect(args)
    complete = print_status(args, status)
    if args.check:
        return 0 if complete else 3

    items = plan(args, status, os_name, sdk_os, arch)
    if args.dry_run:
        print("\nПлан загрузки:" if items else "\nСкачивать нечего.")
        for item in items:
            print("  • " + item)
        if not args.no_wrapper and not status["wrapper"]:
            print("  • обёртка Gradle 8.7 в android/ — создаётся установленным Gradle, без загрузки")
        return 0

    if items:
        mode = obtain_consent(args, items)
        if not status["jdk"]:
            install_jdk(args, os_name, arch)
        java_home = find_java_home(args.jdk_dir)
        if java_version(java_home) is None:
            fail(f"JDK не найден в {args.jdk_dir}")
        if status["sdk_tool"] is None:
            install_cmdline_tools(args, sdk_os, arch)
        packages = needed_packages(args, detect(args))
        if packages:
            install_sdk_packages(args, packages, java_home, mode)
        if not status["gradle"]:
            install_gradle(args, status["gradle_home"])
    status = detect(args)
    if not status["jdk"] or not status["gradle"]:
        fail("JDK 17 или Gradle 8.7 не установлены")
    if not args.no_wrapper:
        generate_wrapper(status["gradle_home"], status["java_home"], args.force_wrapper)
        status = detect(args)
    state = write_state(args, status)
    print()
    complete = print_status(args, status)
    log(f"пути к инструментам записаны: {state}")
    if complete:
        log("готово: соберите APK командой python tools/android/build_apk.py")
    return 0 if complete else 1


if __name__ == "__main__":
    sys.exit(main())
