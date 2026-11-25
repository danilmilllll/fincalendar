#!/usr/bin/env python3
"""Финкалендарь в Google Chrome без сети: с диска (file://) и через локальный сервер (tools/serve.mjs, как npm start).

Запуск из корня репозитория (так же его вызывают CI и npm run ci:local):
    python -X utf8 tools/ci/check_browser.py [--shots <папка>] [--port 8787]

Нужны пакет playwright для Python и установленный Google Chrome (браузеры playwright не скачиваются):
    python -m pip install playwright==1.64.1

Что проверяется:
  - сервер отдаёт index.html, манифест и офлайн-кэш с верными типами; не отдаёт файлы вне app/ и скрытые файлы;
    отклоняет запрос с чужим заголовком Host (защита от подмены DNS);
  - приложение открывается с диска и с сервера: ни одного запроса за пределы file:, data:, blob:, about: и адреса
    сервера, ни одной ошибки в консоли, страница не пустая; на сервере есть манифест для установки как приложения;
  - скриншоты 390×844 и 1440×900 в обоих режимах — в папку --shots (по умолчанию — временная папка).
Код возврата 1 — есть ошибка. Node для сервера — переменная NODE или node из PATH.
"""
import argparse
import os
import pathlib
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2]
APP = ROOT / 'app'
IN_CI = bool(os.environ.get('GITHUB_ACTIONS'))
problems = []


def problem(msg):
    problems.append(msg)
    print(f'::error::{msg}' if IN_CI else f'ошибка: {msg}')


def warning(msg):
    print(f'::warning::{msg}' if IN_CI else f'предупреждение: {msg}')


def start_server(node, port):
    cmd = [node, str(ROOT / 'tools' / 'serve.mjs'), '--no-open', '--port', str(port)]
    if os.name == 'nt':
        return subprocess.Popen(cmd, cwd=ROOT, creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)
    return subprocess.Popen(cmd, cwd=ROOT, start_new_session=True)


def stop_server(server):
    """Останавливает сервер вместе с дочерними процессами (node бывает запускающей обёрткой над настоящим node)."""
    if server.poll() is not None:
        return
    if os.name == 'nt':
        subprocess.run(['taskkill', '/PID', str(server.pid), '/T', '/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        try:
            os.killpg(server.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    try:
        server.wait(timeout=10)
    except subprocess.TimeoutExpired:
        server.kill()


def main():
    ap = argparse.ArgumentParser(description='Финкалендарь в Chrome без сети: с диска и через локальный сервер.')
    ap.add_argument('--shots', help='папка для скриншотов (по умолчанию — временная)')
    ap.add_argument('--port', type=int, default=int(os.environ.get('PORT', '8787')), help='порт локального сервера')
    args = ap.parse_args()

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print('нет пакета playwright: python -m pip install playwright==1.64.1')
        return 3

    shots = pathlib.Path(args.shots) if args.shots else pathlib.Path(tempfile.mkdtemp(prefix='fincal-shots-'))
    shots.mkdir(parents=True, exist_ok=True)
    port = args.port
    base = f'http://127.0.0.1:{port}/'

    def http(path, host=None):
        req = urllib.request.Request(base.rstrip('/') + path)
        if host:
            req.add_header('Host', host)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, r.headers.get('Content-Type', '')
        except urllib.error.HTTPError as e:
            return e.code, e.headers.get('Content-Type', '')

    server = start_server(os.environ.get('NODE') or 'node', port)
    try:
        for _ in range(100):
            if server.poll() is not None:
                problem(f'локальный сервер завершился с кодом {server.returncode} (порт {port} занят?)')
                break
            try:
                urllib.request.urlopen(base, timeout=1).close()
                break
            except Exception:  # noqa: BLE001 — сервер ещё запускается
                time.sleep(0.2)
        else:
            problem('локальный сервер не ответил за 20 секунд')
        if problems:
            return 1

        expected = {'/': 'text/html', '/index.html': 'text/html'}
        if (APP / 'manifest.webmanifest').exists():
            expected['/manifest.webmanifest'] = 'application/manifest+json'
        if (APP / 'sw.js').exists():
            expected['/sw.js'] = 'text/javascript'
        for path, ctype in expected.items():
            status, got = http(path)
            if status != 200 or not got.startswith(ctype):
                problem(f'сервер: {path} — ожидался 200 и {ctype}, получено {status} {got}')
        for path in ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/.git/config']:
            status, _ = http(path)
            if status not in (400, 403, 404):
                problem(f'сервер: {path} — отдан файл вне app/ (код {status})')
        status, _ = http('/index.html', host=f'example.org:{port}')
        if status != 403:
            problem(f'сервер: запрос с чужим Host — ожидался 403, получено {status}')

        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome')
            for label, url, own in [('disk', (APP / 'index.html').as_uri(), ()), ('server', base, (base,))]:
                ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
                page = ctx.new_page()
                requests, errors = [], []
                page.on('request', lambda r: requests.append(r.url))
                page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
                page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(url, wait_until='load')
                page.wait_for_timeout(3000)
                allowed = ('file:', 'data:', 'blob:', 'about:') + own
                external = sorted({u for u in requests if not u.startswith(allowed)})
                for u in external:
                    problem(f'{label}: сетевой запрос {u[:150]}')
                for e in errors:
                    problem(f'{label}: ошибка в консоли — {e[:300]}')
                if label == 'server' and not page.query_selector('link[rel="manifest"]'):
                    if (APP / 'manifest.webmanifest').exists():
                        problem('server: манифест есть, но на странице нет <link rel="manifest"> — установка как приложения недоступна')
                    else:
                        warning('нет app/manifest.webmanifest — установка на ПК как приложения недоступна')
                if len(page.inner_text('body').strip()) < 20:
                    problem(f'{label}: страница пустая')
                page.screenshot(path=str(shots / f'{label}-390x844.png'))
                page.set_viewport_size({'width': 1440, 'height': 900})
                page.wait_for_timeout(500)
                page.screenshot(path=str(shots / f'{label}-1440x900.png'))
                print(f'{label}: {url} — запросов {len(requests)}, внешних {len(external)}, ошибок в консоли {len(errors)}')
                ctx.close()
            browser.close()
    finally:
        stop_server(server)

    print(f'Скриншоты: {shots}')
    print('Итог: ' + ('ошибок нет' if not problems else f'ошибок — {len(problems)}'))
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
