"""Сценарии приёмки веб-приложения Финкалендаря (app/index.html, интерфейс MVP v2) в headless Chrome.

Использует установленный Google Chrome через playwright (channel="chrome"), браузеры playwright не скачиваются.
Запуск из корня репозитория:
  python -X utf8 qa/tools/demo_flows.py            # все сценарии + скриншоты
  python -X utf8 qa/tools/demo_flows.py --no-shots # без скриншотов

Печатает PASS/FAIL по каждому пункту и итог. Код возврата 1, если есть FAIL.
Приложение не делает ни одного сетевого запроса: любой запрос не к file:/data:/blob: — FAIL, как и нарушение CSP.
Скриншоты (qa/screenshots/): app-390x844.png, app-1440x900.png, app-390-offers.png, app-390-day.png,
app-390-offer-sheet.png, app-1440-api.png, app-390-dec-gap.png (разрыв 20 декабря без вариантов),
app-390-savings-gap.png (копилка не по силам), app-390-insurance-sheet.png (лист страховки),
app-390-savings-reduce.png (после «Откладывать по 500 ₽»: лимит без взноса в копилку).
"""
import argparse, base64, functools, http.server, json, pathlib, re, sys, threading

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
from shoot import JS_DEMO_CHECKS, JS_CSP_LISTENER, JS_FONTS, LOCAL_SCHEMES  # те же проверки, что и в shoot.py  # noqa: E402

URL = (ROOT / "app" / "index.html").resolve().as_uri()
SHOTS = ROOT / "qa" / "screenshots"
RESULTS = []
CONSOLE = []


def check(name, ok, detail=""):
    RESULTS.append(bool(ok))
    tail = f" — {detail}" if detail else ""
    print(f"{'PASS' if ok else 'FAIL'}  {name}{tail}", flush=True)


def watch(pg, w, local=()):
    """Ошибки консоли, внешние запросы (local — адреса локального сервера сценария) и нарушения CSP."""
    pg.add_init_script(JS_CSP_LISTENER)
    pg.on("console", lambda m: CONSOLE.append(f"{w}: {m.type}: {m.text}") if m.type in ("error", "warning") else None)
    pg.on("pageerror", lambda e: CONSOLE.append(f"{w}: pageerror: {e}"))
    pg.on("request", lambda r: (not r.url.startswith(LOCAL_SCHEMES + tuple(local))) and CONSOLE.append(f"{w}: внешний запрос {r.url}"))
    return pg


def csp_violations(pg):
    """Нарушения CSP на странице (собирает JS_CSP_LISTENER); вызывать перед pg.close()."""
    v = pg.evaluate("() => window.__cspViolations || []")
    CONSOLE.extend(f"нарушение CSP: {x}" for x in v)
    return v


def open_page(browser, w, h):
    return watch(browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=1), w)


def goto(pg, wait=True):
    pg.goto(URL, wait_until="domcontentloaded")
    if wait:
        pg.wait_for_selector('#scroll[aria-busy="false"] .hero', timeout=6000)
        pg.wait_for_timeout(250)


def events(pg):
    return pg.evaluate("() => window.__fcEvents.map(e => ({...e}))")


def names(pg):
    return [e["name"] for e in events(pg)]


def click(pg, selector, wait=350):
    pg.locator(selector).first.scroll_into_view_if_needed()
    pg.locator(selector).first.click()
    pg.wait_for_timeout(wait)


def text(pg, selector):
    loc = pg.locator(selector)
    return loc.first.inner_text() if loc.count() else ""


def next_month(pg, times=1):
    for _ in range(times):
        click(pg, '[data-act="next"]', 250)


def credit_on_screen(pg):
    return pg.evaluate("""() => [...document.querySelectorAll('#scroll [data-act="offer-open"]')]
      .filter(b => /^(limit|installment):/.test(b.dataset.id) && b.offsetParent !== null).map(b => b.dataset.id)""")


def layout_issues(pg, label):
    """Проверки shoot.py (текст < 12 px, кнопки < 40 px, обрезание, горизонтальная прокрутка) по всей высоте экрана."""
    out = {"small_text": set(), "small_targets": set(), "clipped": set(), "hscroll": None}
    scroller = "#sheet" if pg.evaluate("() => document.getElementById('wrap').classList.contains('open')") else "#scroll"
    total = pg.evaluate(f"() => document.querySelector('{scroller}').scrollHeight")
    view = pg.evaluate(f"() => document.querySelector('{scroller}').clientHeight") or 1
    y = 0
    while True:
        pg.evaluate(f"(y) => document.querySelector('{scroller}').scrollTop = y", y)
        pg.wait_for_timeout(60)
        r = pg.evaluate(JS_DEMO_CHECKS, True)
        for k in ("small_text", "small_targets", "clipped"):
            out[k].update(r[k])
        out["hscroll"] = out["hscroll"] or r["hscroll"]
        if y + view >= total:
            break
        y += max(200, view - 160)
    pg.evaluate(f"() => document.querySelector('{scroller}').scrollTop = 0")
    return {k: (sorted(v) if isinstance(v, set) else v) for k, v in out.items()}, label


LAYOUT = []
DASH = []

# Обычный пробел (U+0020) перед «—» в тексте страницы, aria-label и заголовке (copy.md, раздел 0; C-41).
# Ответ API (<pre>) — данные, а не тексты интерфейса, поэтому не проверяется.
JS_DASH = """() => {
  const out = new Set();
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const p = n.parentElement;
    if (!p || p.closest('script,style,pre')) continue;
    if (/\\u0020—/.test(n.textContent)) out.add(n.textContent.replace(/\\s+/g, ' ').trim().slice(0, 90));
  }
  for (const el of document.querySelectorAll('[aria-label]')) if (/\\u0020—/.test(el.getAttribute('aria-label'))) out.add('aria: ' + el.getAttribute('aria-label').slice(0, 90));
  if (/\\u0020—/.test(document.title)) out.add('title: ' + document.title);
  return [...out];
}"""


def collect_layout(pg, label):
    LAYOUT.append(layout_issues(pg, label))
    DASH.extend(f"{label}: {s}" for s in pg.evaluate(JS_DASH))


def contrast_check(pg, theme):
    """Контраст текста цвета --muted на стекле в теме theme (light / dark) на видимой части экрана.
    Текст прячется, фон под строками снимается скриншотом: прямоугольники строк (Range по текстовым узлам),
    в каждом — 90-й перцентиль яркости фона (устойчиво к отдельным бликам). Возвращает худшую строку."""
    pg.evaluate("(t) => document.documentElement.setAttribute('data-theme', t)", theme)
    pg.wait_for_timeout(150)
    rects = pg.evaluate("""() => {
      const muted = getComputedStyle(document.documentElement).getPropertyValue('--muted').trim();
      const tmp = document.createElement('i'); tmp.style.color = muted; document.body.appendChild(tmp);
      const target = getComputedStyle(tmp).color; tmp.remove();
      const out = [];
      for (const el of document.querySelectorAll('#scroll *')) {
        if (getComputedStyle(el).color !== target) continue;
        for (const n of el.childNodes) {
          if (n.nodeType !== 3 || !n.textContent.trim()) continue;
          const rg = document.createRange(); rg.selectNodeContents(n);
          for (const r of rg.getClientRects()) {
            if (r.width < 4 || r.height < 4 || r.top < 0 || r.bottom > innerHeight - 110) continue;
            out.push({x: r.left, y: r.top, w: r.width, h: r.height, t: n.textContent.trim().slice(0, 30)});
          }
        }
      }
      return {rects: out.slice(0, 80), color: target};
    }""")
    pg.add_style_tag(content="#scroll *, #scroll *::before, #scroll *::after { color: transparent !important; text-shadow: none !important }")
    pg.wait_for_timeout(150)
    png = pg.screenshot()
    pg.evaluate("() => { const s = [...document.querySelectorAll('style')].pop(); s.remove(); }")
    b64 = base64.b64encode(png).decode()
    res = pg.evaluate("""async ([b64, rects, color]) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d', {willReadFrequently: true}); g.drawImage(img, 0, 0);
      const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      const L = (r, gg, b) => 0.2126 * lin(r) + 0.7152 * lin(gg) + 0.0722 * lin(b);
      const m = color.match(/\\d+/g).map(Number); const Lt = L(m[0], m[1], m[2]);
      let worst = {ratio: 99, lines: rects.length};
      for (const r of rects) {
        const d = g.getImageData(Math.round(r.x), Math.round(r.y), Math.max(1, Math.round(r.w)), Math.max(1, Math.round(r.h))).data;
        const ls = [];
        for (let i = 0; i < d.length; i += 4) ls.push(L(d[i], d[i + 1], d[i + 2]));
        ls.sort((a, b) => a - b);
        const bg = ls[Math.floor(ls.length * 0.9)] || 0;
        const ratio = (Math.max(Lt, bg) + 0.05) / (Math.min(Lt, bg) + 0.05);
        if (ratio < worst.ratio) worst = {ratio: Math.round(ratio * 100) / 100, text: r.t, lines: rects.length};
      }
      return worst;
    }""", [b64, rects["rects"], rects["color"]])
    pg.evaluate("() => document.documentElement.removeAttribute('data-theme')")
    return res


# ---------- без сети: встроенный pdf.js, локальный сервер для проверки «как в оболочке» ----------
def make_pdf():
    """Небольшой PDF с текстовым слоем (base64) — проверка запуска pdf.js, не разбора выписок."""
    try:
        import pymupdf
        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 100), "Statement 2026-10-11 income 58725.00 expense 45000.00", fontsize=11)
        data = doc.tobytes()
        doc.close()
    except ImportError:  # без PyMuPDF — минимальный PDF вручную
        nl = bytes([10])
        body = b"BT /F1 11 Tf 72 742 Td (Statement 2026-10-11 income 58725.00 expense 45000.00) Tj ET"
        objs = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
                b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
                b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>", b"<</Length %d>>stream" % len(body) + nl + body + nl + b"endstream"]
        data, offs = b"%PDF-1.4" + nl, []
        for i, o in enumerate(objs, 1):
            offs.append(len(data))
            data += b"%d 0 obj" % i + o + b"endobj" + nl
        xref = len(data)
        data += b"xref" + nl + b"0 %d" % (len(objs) + 1) + nl + b"0000000000 65535 f " + nl + b"".join(b"%010d 00000 n " % o + nl for o in offs)
        data += b"trailer<</Root 1 0 R/Size %d>>" % (len(objs) + 1) + nl + b"startxref" + nl + b"%d" % xref + nl + b"%%EOF" + nl
    return base64.b64encode(data).decode()


# Разбор PDF встроенным pdf.js: как его будет вызывать импорт выписок (isEvalSupported: false — в CSP нет unsafe-eval).
JS_PDF = """async (b64) => {
  const lib = globalThis.pdfjsLib;
  if (!lib) return {error: 'нет pdfjsLib'};
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const t0 = performance.now(), out = {version: lib.version};
  try {
    const task = lib.getDocument({data: bytes, isEvalSupported: false});
    const doc = await task.promise;
    const tc = await (await doc.getPage(1)).getTextContent();
    out.text = tc.items.map((i) => i.str).join(' ');
    out.pages = doc.numPages;
    const port = lib.GlobalWorkerOptions.workerPort;
    out.worker = port ? 'port:' + port.constructor.name : (task._worker && task._worker._webWorker ? 'src:' + task._worker._webWorker.constructor.name : 'нет');
    out.src = String(lib.GlobalWorkerOptions.workerSrc || '').slice(0, 5);
    await doc.destroy();
  } catch (e) { out.error = String((e && e.message) || e); }
  out.ms = Math.round(performance.now() - t0);
  return out;
}"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path.startswith("/favicon"):
            self.send_response(204); self.end_headers(); return
        super().do_GET()


def start_server():
    """http://127.0.0.1:<порт> с папкой app/ — источник не «null», как у оболочки и установленного приложения."""
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT / "app")))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-shots", action="store_true")
    args = ap.parse_args()
    SHOTS.mkdir(parents=True, exist_ok=True)
    shot = (lambda pg, name: None) if args.no_shots else (lambda pg, name: pg.screenshot(path=str(SHOTS / name)))

    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True)

        # ---------- 1. Загрузка, ответ API, «Банк нашёл», аванс, сетка (390×844) ----------
        pg = open_page(b, 390, 844)
        goto(pg, wait=False)
        sk = pg.evaluate("""() => ({busy: document.getElementById('scroll').getAttribute('aria-busy'),
          sk: document.querySelectorAll('#scroll .sk').length, status: (document.querySelector('#scroll [role=status]') || {}).textContent || '',
          tabs: document.getElementById('seg').getAttribute('aria-disabled'), title: document.getElementById('hdrTitle').textContent})""")
        check("Загрузка: стеклянный скелетон, «Получаем данные из банка…», вкладки неактивны",
              sk["busy"] == "true" and sk["sk"] >= 4 and "Получаем данные из банка" in sk["status"] and sk["tabs"] == "true" and sk["title"] == "Октябрь", json.dumps(sk, ensure_ascii=False))
        pg.wait_for_selector('#scroll[aria-busy="false"] .hero', timeout=6000)
        pg.wait_for_timeout(1200)
        ev = events(pg)
        nm = [e["name"] for e in ev]
        loaded = next((e for e in ev if e["name"] == "api_loaded"), {})
        hero = text(pg, ".hero")
        check("Скелетон → данные: api_request → api_loaded (600–900 мс + рендер), строка «Данные из банка на 11 октября»",
              nm[:2] == ["api_request", "api_loaded"] and 600 <= loaded.get("ms", 0) <= 1400 and "Данные из банка на 11\u00a0октября" in hero and loaded.get("transactions") == 344,
              f"ms={loaded.get('ms')}, события: {nm[:5]}")
        shot(pg, "app-390x844.png")
        check("После загрузки: view_open{month} и month_open{2026-10, load}", any(e["name"] == "view_open" and e.get("view") == "month" for e in ev) and any(e["name"] == "month_open" and e.get("month") == "2026-10" and e.get("from") == "load" for e in ev))

        sg = pg.evaluate("""() => [...document.querySelectorAll('#scroll .sg-card')].map(c => c.innerText)""")
        proof_ok = all(re.search(r"\d+ списани\w* подряд, последние\u00a0— \d+\s\S+, \d+\s\S+, \d+\s\S+", x) for x in sg)
        rows = pg.evaluate("""() => [...document.querySelectorAll('#scroll .row')].map(r => r.innerText.replace(/\\s+/g, ' '))""")
        confirmed = [r for r in rows if "каждый месяц · подтверждено" in r]
        check("«Банк нашёл»: 3 карточки с доказательством (даты списаний) + 2 подтверждённых (аренда, ЖКУ)",
              len(sg) == 3 and proof_ok and any("Аренда квартиры" in r for r in confirmed) and any("ЖКУ" in r for r in confirmed)
              and all(any(n in x for x in sg) for n in ("Фитнес-клуб", "Онлайн-кинотеатр", "Мобильная связь")), f"{len(sg)} карточки; {sg[:1]}")
        adv = text(pg, ".avans")
        check("Аванс октября — 23-го с подписью о сдвиге (25-е — выходной)", "Аванс 23\u00a0октября: ≈\u00a058\u00a0725\u00a0₽" in adv and "25-е\u00a0— выходной, выплата сдвинута на 23-е" in adv, adv.replace("\n", " ")[:160])
        sat = pg.evaluate("""() => { const b = document.querySelector('button.day[data-date="2026-10-17"]');
          return {char: b.dataset.char, label: b.querySelector('.cl') ? b.querySelector('.cl').innerText.replace(/\\n/g, ' ') : '', aria: b.getAttribute('aria-label')}; }""")
        check("Сетка: суббота 17 октября — «много трат» под числом", sat["char"] == "busy" and sat["label"] == "много трат" and "Много трат" in sat["aria"], json.dumps(sat, ensure_ascii=False))
        aria = pg.evaluate("""() => [...document.querySelectorAll('button.day')].map(b => b.getAttribute('aria-label') || '')""")
        check("aria-label у всех дней сетки (дата, день недели, характер, события, прогноз)", len(aria) == 31 and all(re.match(r"^\d+\s\S+, \S+\. .+\. .+\. .+", a) for a in aria), aria[16][:120] if len(aria) > 16 else "")
        fit = pg.evaluate("""() => { const bad = []; for (const b of document.querySelectorAll('button.day')) for (const s of b.querySelectorAll('.cl > span')) { if (s.getBoundingClientRect().width > b.clientWidth + 0.5) bad.push(b.dataset.date + ' ' + s.textContent); } return {bad, forms: window.__fcCharForms}; }""")
        check("Подписи характера дня 12 px помещаются в ячейку (короткие формы, замер)", not fit["bad"], json.dumps(fit, ensure_ascii=False))
        fs = pg.evaluate("""() => [...document.querySelectorAll('.cl')].map(e => parseFloat(getComputedStyle(e).fontSize))""")
        check("Подписи под числами — не меньше 12 px", fs and min(fs) >= 12, f"min={min(fs) if fs else None}")
        ring = pg.evaluate("() => document.querySelector('.avans svg.ring text').textContent")
        check("Кольцо аванса октября: «50 %» (11 из 22 рабочих дней) — с неразрывным пробелом перед %", ring == "50\u00a0%", repr(ring))
        pay = pg.evaluate("""() => { const b = document.querySelector('button.day[data-date="2026-10-20"]'); return {char: b.dataset.char, aria: b.getAttribute('aria-label')}; }""")
        check("aria-label дня с ЖКУ 7 863 ₽: «Обязательный платёж», а не «Крупный» (крупный — от 50 000 ₽)",
              pay["char"] == "payment" and "Обязательный платёж" in pay["aria"] and "Крупный" not in pay["aria"], pay["aria"][:120])
        leg = pg.evaluate("""() => ({legend: [...document.querySelectorAll('.cal .legend b')].map(b => b.textContent), forms: window.__fcCharForms,
          grid: [...document.querySelectorAll('button.day[data-char="payment"] .cl')].map(e => e.innerText)})""")
        pay_legend = next((x for x in leg["legend"] if "от 5" in x), "")
        check("Легенда подписей той же формой, что сетка («платёж» ↔ «платёж от 5 000 ₽»)",
              leg["grid"] and all(g in pay_legend for g in leg["grid"]) and pay_legend.startswith(leg["grid"][0]), json.dumps(leg, ensure_ascii=False)[:240])

        # credit ≤ 1 на «Месяце»: октябрь, ноябрь, декабрь
        counts = {}
        click(pg, '[data-act="view"][data-v="month"]', 100)
        counts["2026-10"] = credit_on_screen(pg)
        collect_layout(pg, "Месяц: октябрь")
        for theme in ("light", "dark"):
            c = contrast_check(pg, theme)
            check(f"Контраст подписей --muted на стекле ≥ 4,5:1 — тема {theme}, верх экрана «Месяц», худшая строка", c["ratio"] >= 4.5, json.dumps(c, ensure_ascii=False))
        next_month(pg)
        counts["2026-11"] = credit_on_screen(pg)
        nov1 = pg.evaluate("""() => { const b = document.querySelector('button.day[data-date="2026-11-01"]');
          const a = getComputedStyle(b, '::after'); return {red: b.classList.contains('red'), char: b.dataset.char, label: (b.querySelector('.cl') || {}).innerText || '', after: a.content, bg: a.backgroundColor, h: a.height}; }""")
        check("День с минусом подчёркнут: 1 ноября — красная черта и «не хватит»", nov1["red"] and nov1["char"] == "short" and nov1["after"] != "none" and nov1["bg"] == "rgb(255, 154, 168)" and "хватит" in nov1["label"], json.dumps(nov1, ensure_ascii=False))
        collect_layout(pg, "Месяц: ноябрь")
        next_month(pg)
        counts["2026-12"] = credit_on_screen(pg)
        d20 = text(pg, '#scroll section[data-group="gap:2026-12-20"]')
        pg.locator('#scroll section[data-group="gap:2026-12-20"]').scroll_into_view_if_needed()
        pg.wait_for_timeout(150)
        shot(pg, "app-390-dec-gap.png")
        check("Декабрь: разрыв 20 декабря — без лимита трат на 74 дня и без кредита; честная строка «вариантов без кредита нет … с 17 декабря»",
              "Вариантов без кредита нет" in d20 and "с 17\u00a0декабря" in d20 and "Тратить до" not in d20 and "Кредитный лимит" not in d20, d20.replace("\n", " ")[:260])
        collect_layout(pg, "Месяц: декабрь")
        check("На «Месяце» не больше одного кредитного оффера (октябрь, ноябрь, декабрь)", all(len(v) <= 1 for v in counts.values()) and counts["2026-10"] == ["limit:2026-11-01"], json.dumps(counts))
        inc = text(pg, '#scroll .alert.info')
        check("Декабрь: карточка события дохода «17 декабря — отпускные, ≈ 68 000 ₽» без кредита", "17\u00a0декабря\u00a0— отпускные, ≈\u00a068\u00a0000\u00a0₽" in inc and "без кредита" in inc, inc[:120])
        # «Год»
        click(pg, '[data-act="view"][data-v="year"]')
        yr = pg.evaluate("""() => [...document.querySelectorAll('#scroll .yr')].map(b => b.innerText.replace(/[\\n\\t ]+/g, ' '))""")
        check("«Год»: 12 строк, январь — аванс ≈ 31 320 ₽, февраль ≈ 61 816 ₽, «мин.» у месяцев с прогнозом",
              len(yr) == 12 and "31\u00a0320" in yr[0] and "61\u00a0816" in yr[1] and "мин." in yr[9] and "история" in yr[0], yr[0][:80])
        collect_layout(pg, "Год")
        # июнь: 21 рабочий день — «10 из 21 рабочего дня» (согласование после числа)
        click(pg, '#scroll [data-act="year-month"][data-month="2026-06"]', 400)
        jun = pg.evaluate("""() => ({adv: (document.querySelector('#scroll .avans p') || {}).innerText || '',
          notes: [...document.querySelectorAll('#scroll .rows .row small')].map(s => s.innerText).filter(s => / из \\d+ /.test(s))})""")
        check("Июнь: «10 из 21 рабочего дня приходятся на 1–15 число» — и в карточке аванса, и в списке событий",
              jun["adv"].startswith("10 из 21 рабочего дня приходятся на 1–15 число.") and jun["notes"] and all("из 21 рабочего дня" in s for s in jun["notes"]), json.dumps(jun, ensure_ascii=False))
        collect_layout(pg, "Месяц: июнь")
        # «Предложения»
        click(pg, '[data-act="view"][data-v="offers"]')
        shot(pg, "app-390-offers.png")
        grp = pg.evaluate("""() => { const g = document.querySelector('#scroll [data-group="income:2026-12-17"]'); if (!g) return null;
          return {head: g.querySelector('h3').innerText, ctx: (g.querySelector('.ctx') || {}).innerText || '', chips: [...g.querySelectorAll('.tags .chip:first-child')].map(c => c.innerText), items: [...g.querySelectorAll('.item h4')].map(h => h.innerText)}; }""")
        check("«Предложения»: отпускные 17 декабря → партнёрские офферы, без кредита",
              grp is not None and "17\u00a0декабря · отпускные ≈\u00a068\u00a0000\u00a0₽" in grp["head"] and grp["chips"] and all(cp in ("партнёр", "накопления") for cp in grp["chips"])
              and "К поступлениям банк не предлагает кредит" in grp["ctx"] and len(grp["items"]) >= 3, json.dumps(grp, ensure_ascii=False)[:300])
        rule = text(pg, "#scroll .rule")
        tabs = pg.evaluate("""() => [...document.querySelectorAll('#scroll [role=tab]')].map(t => t.innerText)""")
        check("«Предложения»: правило показа и фильтры «Все · Новые · Принятые · Скрытые»", "Кредит\u00a0— только при прогнозе нехватки" in rule and len(tabs) == 4, str(tabs))
        feed_credit = pg.evaluate("""() => [...document.querySelectorAll('#scroll .group')].map(g => ({g: g.dataset.group, credit: [...g.querySelectorAll('.item')].filter(i => i.querySelector('.tags .chip').innerText === 'кредит').length,
          free: [...g.querySelectorAll('.item')].filter(i => ['бесплатно', 'накопления'].includes(i.querySelector('.tags .chip').innerText)).length,
          costs: [...g.querySelectorAll('.item')].filter(i => i.querySelector('.tags .chip').innerText === 'кредит').map(i => i.querySelector('.cost').innerText)}))""")
        check("В ленте у каждого кредита есть бесплатная альтернатива в группе и цена в ₽", all((x["credit"] == 0 or x["free"] > 0) and all("₽" in c for c in x["costs"]) for x in feed_credit), json.dumps(feed_credit, ensure_ascii=False)[:300])
        collect_layout(pg, "Предложения")
        none = text(pg, '#scroll [data-group="income:2026-12-17"] p.sub')
        check("Отпускные: «Отложить … не из чего» объяснено прогнозом — до аванса 25 декабря минус до −14 137 ₽",
              "до аванса 25\u00a0декабря остаток по прогнозу уйдёт в минус\u00a0— до −14\u00a0137\u00a0₽ 24\u00a0декабря" in none, none)
        bare = pg.evaluate("""() => ['gap:2026-12-20', 'gap:2026-12-26'].map(id => { const g = document.querySelector(`#scroll [data-group="${id}"]`); return g ? g.innerText.replace(/\\s+/g, ' ') : null; })""")
        check("«Предложения»: разрывы 20 и 26 декабря без вариантов видны в ленте с честной строкой (на них ссылается «Месяц»)",
              all(b and "Вариантов без кредита нет" in b for b in bare), json.dumps(bare, ensure_ascii=False)[:260])
        big_ctx = text(pg, '#scroll [data-group="big_payment:2026-12-10"] .ctx')
        check("«Предложения», обучение: дефицит серии — «до отпускных 17 декабря не хватит 63 474 ₽», как на «Месяце» (не «в этот день»)",
              big_ctx == "Платёж больше 50\u00a0000\u00a0₽. По прогнозу до отпускных 17\u00a0декабря не хватит 63\u00a0474\u00a0₽.", big_ctx)
        inst_feed = text(pg, '#scroll [data-group="big_payment:2026-12-10"] .item')
        check("Лента: рассрочка без тавтологии «оплатит оплату»", "оплатит оплату" not in inst_feed and "Банк оплатит 120\u00a0000\u00a0₽ 10\u00a0декабря" in inst_feed, inst_feed.replace("\n", " ")[:160])
        click(pg, '#scroll [data-act="offer-open"][data-id="insurance:2026-12-17"]', 600)
        ins = text(pg, "#sheet .eff")
        shot(pg, "app-390-insurance-sheet.png")
        check("Лист страховки: «было → станет» — «Прогноз на 17 декабря: 1 726 ₽ вместо 3 226 ₽»", ins == "Прогноз на 17\u00a0декабря: 1\u00a0726\u00a0₽ вместо 3\u00a0226\u00a0₽", ins)
        collect_layout(pg, "Лист оффера: страховка")
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(400)
        csp_violations(pg)
        pg.close()

        # ---------- 2. Карточка нехватки, лист оффера, принятие лимита (390×844) ----------
        pg = open_page(b, 390, 844)
        goto(pg)
        card = '#scroll section[data-group="gap:2026-11-01"]'
        vars_ = pg.evaluate(f"""() => [...document.querySelectorAll('{card} .var h4')].map(h => h.innerText)""")
        cost = text(pg, f"{card} .var .cost")
        no_open_yet = "offer_open" not in names(pg)
        cls = pg.evaluate(f"""() => [...document.querySelectorAll('{card} .var .acts .btn:first-child')].map(b => [b.dataset.id, b.classList.contains('pri') ? 'pri' : 'sec'])""")
        check("Кредит не выделяется ярче: «Подключить лимит» — btn sec, основной стиль — у первого бесплатного варианта (перенос)",
              cls == [["limit:2026-11-01", "sec"], ["move:2026-11-01", "pri"], ["cut:2026-11-01", "sec"]], json.dumps(cls))
        check("Нехватка: три варианта в порядке лимит → перенос → снижение трат",
              len(vars_) == 3 and vars_[0].startswith("Кредитный лимит 13\u00a0000\u00a0₽ до 10\u00a0ноября") and vars_[1].startswith("Перенести аренду на 10\u00a0ноября") and vars_[2].startswith("Тратить до 850\u00a0₽ в день"), str(vars_))
        check("Стоимость лимита в ₽ видна до нажатия: «≈ 93 ₽ за 9 дней … 29 % годовых, условно»", no_open_yet and "≈\u00a093\u00a0₽ за 9 дней" in cost and "29\u00a0% годовых, условно" in cost, cost)
        gw = [e for e in events(pg) if e["name"] == "gap_warning_shown"]
        check("gap_warning_shown{date, deficit} — один раз на дату разрыва", len(gw) == 1 and gw[0].get("date") == "2026-11-01" and gw[0].get("deficit") == 12887, json.dumps(gw, ensure_ascii=False))
        # «Почему я это вижу»
        click(pg, f'{card} [data-act="why"]', 200)
        why = pg.evaluate(f"""() => {{ const b = document.querySelector('{card} [data-act="why"]'); const p = document.getElementById(b.getAttribute('aria-controls')); return {{exp: b.getAttribute('aria-expanded'), vis: !p.hidden, text: p.innerText}}; }}""")
        check("«Почему я это вижу» раскрывается (aria-expanded) и пишет why_open", why["exp"] == "true" and why["vis"] and "только при прогнозе нехватки" in why["text"] and "why_open" in names(pg))
        # ноябрь: до и после принятия лимита
        next_month(pg)
        before = pg.evaluate("""() => ({min: document.querySelector('.hero .sub').innerText, d: document.querySelector('.hero svg.spark path:last-of-type').getAttribute('d')})""")
        click(pg, '#scroll [data-act="offer-open"][data-id="limit:2026-11-01"]', 600)
        sheet = text(pg, "#sheet")
        alt_btns = pg.evaluate("""() => [...document.querySelectorAll('#sheet .alt .btn')].map(b => b.innerText)""")
        check("Лист лимита: событие, сумма, срок, стоимость ≈ 93 ₽ в плашке, «Без кредита» с бесплатными вариантами",
              "1\u00a0ноября\u00a0— денег может не хватить" in sheet and "Кредитный лимит 13\u00a0000\u00a0₽ до 10\u00a0ноября" in sheet and "≈\u00a093\u00a0₽" in sheet and len(alt_btns) == 2 and "offer_open" in names(pg), str(alt_btns))
        btns = pg.evaluate("""() => [...document.querySelectorAll('#sheet .sacts .btn')].map(b => { const r = b.getBoundingClientRect(); return [b.innerText, Math.round(r.width), Math.round(r.height), Math.round(r.top)]; })""")
        check("Кнопки листа: «Подключить лимит на 13 000 ₽» и «Не сейчас» одной высоты, в одну строку на 390 px",
              len(btns) == 2 and btns[0][0] == "Подключить лимит на 13\u00a0000\u00a0₽" and btns[1][0] == "Не сейчас" and btns[0][2] == btns[1][2] and btns[0][3] == btns[1][3] and btns[0][2] >= 40, str(btns))
        shot(pg, "app-390-offer-sheet.png")
        collect_layout(pg, "Лист оффера: лимит")
        click(pg, '#sheet [data-act="sheet-accept"]', 700)
        after = pg.evaluate("""() => ({min: document.querySelector('.hero .sub').innerText, d: document.querySelector('.hero svg.spark path:last-of-type').getAttribute('d'),
          status: (document.querySelector('#scroll .done h4') || {}).innerText || '', toast: document.getElementById('toast').innerText, red: document.querySelectorAll('#scroll button.day.red').length})""")
        acc = [e for e in events(pg) if e["name"] == "offer_accept"]
        upd = [e for e in events(pg) if e["name"] == "forecast_update"]
        check("Принятие лимита меняет минимум прогноза и график; тост и карточка-статус",
              before["min"] != after["min"] and before["d"] != after["d"] and "Банк подключил лимит 13\u00a0000\u00a0₽ до 10\u00a0ноября" in after["status"] and "Банк подключил лимит" in after["toast"] and after["red"] == 0,
              f"{before['min']} → {after['min']}; тост: {after['toast']}")
        check("offer_accept{limit, credit, gap, cost_rub 93} и forecast_update без разрыва 1 ноября",
              acc and acc[-1].get("offer_id") == "limit:2026-11-01" and acc[-1].get("cost_rub") == 93 and acc[-1].get("trigger") == "gap" and upd and upd[-1].get("gap_date") != "2026-11-01", json.dumps(acc[-1:] + upd[-1:], ensure_ascii=False))
        counts2 = {}
        for mk, cmd in (("2026-11", None), ("2026-12", "next")):
            if cmd:
                next_month(pg)
            counts2[mk] = credit_on_screen(pg)
        click(pg, '[data-act="prev"]', 200)
        click(pg, '[data-act="prev"]', 200)
        counts2["2026-10"] = credit_on_screen(pg)
        check("После лимита на «Месяце» всё ещё ≤ 1 кредитного оффера; в слот октября пришла рассрочка", all(len(v) <= 1 for v in counts2.values()) and counts2["2026-10"] == ["installment:2026-12-10"], json.dumps(counts2))
        csp_violations(pg)
        pg.close()

        # ---------- 3. Обучение 10 декабря: рассрочка и копилка ----------
        pg = open_page(b, 390, 844)
        goto(pg)
        next_month(pg, 2)
        big = '#scroll section[data-group="big_payment:2026-12-10"]'
        bt = text(pg, big)
        check("Обучение 10 декабря: рассрочка (21 725 ₽ в месяц, переплата 10 350 ₽) и копилка (40 000 ₽, доход ≈ 1 427 ₽)",
              "10\u00a0декабря\u00a0— оплата обучения, 120\u00a0000\u00a0₽" in bt and "21\u00a0725\u00a0₽ в месяц" in bt and "Переплата 10\u00a0350\u00a0₽" in bt and "Копилка: 40\u00a0000\u00a0₽ с каждой выплаты" in bt and "1\u00a0427\u00a0₽" in bt and "9\u00a0июня" in bt, bt.replace("\n", " ")[:220])
        min_before = text(pg, ".hero .sub")
        click(pg, f'{big} [data-act="offer-open"][data-id="installment:2026-12-10"]', 600)
        radios = pg.evaluate("""() => [...document.querySelectorAll('#sheet [role=radio]')].map(r => [r.innerText, r.getAttribute('aria-checked')])""")
        click(pg, '#sheet [role=radio][data-months="3"]', 300)
        s3 = text(pg, "#sheet .plate")
        check("Лист рассрочки: срок 3 / 6 / 12 (radiogroup), для 3 мес. — переплата 5 847 ₽ до нажатия",
              [r[0] for r in radios] == ["3 мес.", "6 мес.", "12 мес."] and radios[1][1] == "true" and "Переплата 5\u00a0847\u00a0₽" in s3 and "offer_term_select" in names(pg), str(radios))
        collect_layout(pg, "Лист оффера: рассрочка")
        click(pg, '#sheet [data-act="sheet-accept"]', 700)
        min_after = text(pg, ".hero .sub")
        st = text(pg, f"{big} .done")
        toast = text(pg, "#toast")
        check("Принятие рассрочки меняет прогноз декабря; карточка-статус с графиком платежей",
              min_before != min_after and "Рассрочка на 3 месяца: 41\u00a0949\u00a0₽ в месяц" in st and "41\u00a0949" in toast, f"{min_before} → {min_after}")
        csp_violations(pg)
        pg.close()

        pg = open_page(b, 390, 844)
        goto(pg)
        next_month(pg, 2)
        min_before = text(pg, ".hero .sub")
        click(pg, f'{big} [data-act="offer-open"][data-id="savings:2026-12-10"]', 600)
        ss = text(pg, "#sheet")
        click(pg, '#sheet [data-act="sheet-accept"]', 700)
        min_after = text(pg, ".hero .sub")
        click(pg, '[data-act="prev"]', 200)
        click(pg, '[data-act="prev"]', 200)
        sgap = text(pg, '#scroll section[data-group^="gap:2026-10-26"]')
        check("Копилка: лист с эффектом «уйдёт в минус 26 октября»; принятие меняет прогноз; минус из-за копилки — без кредита",
              "26\u00a0октября" in ss and min_before != min_after and "Копилка не по силам" in sgap and not credit_on_screen(pg), f"{min_before} → {min_after}")
        red = text(pg, '#scroll section[data-group^="gap:2026-10-26"] .var')
        pg.locator('#scroll section[data-group^="gap:2026-10-26"]').scroll_into_view_if_needed()
        pg.wait_for_timeout(150)
        shot(pg, "app-390-savings-gap.png")
        check("«Копилка не по силам: минус с 26 октября»; «Откладывать по 500 ₽» не обещает «минуса не будет» и называет минус с 1 ноября",
              "Копилка не по силам: минус с 26\u00a0октября" in sgap and "Минуса не будет" not in red and "накопится только 1\u00a0500\u00a0₽ из 120\u00a0000\u00a0₽" in red and "Минус с 1\u00a0ноября останется" in red,
              red.replace("\n", " ")[:220])
        next_month(pg, 2)
        a10 = pg.evaluate("""() => document.querySelector('button.day[data-date="2026-12-10"]').getAttribute('aria-label')""")
        check("aria-label 10 декабря с копилкой: оплата 120 000 ₽ из копилки и доход 1 427 ₽ — отдельно",
              "Платёж: оплата обучения из копилки, 120\u00a0000\u00a0₽; поступление: доход по копилке, 1\u00a0427\u00a0₽" in a10, a10[:200])
        # лист дня 30 октября внутри минуса из-за копилки называет её карточку и ведёт к ней (C-42)
        click(pg, '[data-act="prev"]', 200)
        click(pg, '[data-act="prev"]', 200)
        click(pg, 'button.day[data-date="2026-10-30"]', 600)
        d30 = text(pg, "#sheet")
        click(pg, '#sheet [data-act="show-gap"]', 700)
        foc30 = pg.evaluate("() => document.activeElement.dataset ? document.activeElement.dataset.group || null : null")
        check("Лист 30 октября с копилкой: «Варианты — в карточке «Копилка не по силам: минус с 26 октября»», кнопка ведёт к ней",
              "Варианты\u00a0— в карточке «Копилка не по силам: минус с 26\u00a0октября»." in d30 and foc30 == "gap:2026-10-26", f"{foc30}: {d30.replace(chr(10), ' ')[:170]}")
        # «Откладывать по 500 ₽»: эффект, карточка-статус и лимит пересчитаны (C-39, C-40)
        click(pg, '#scroll [data-act="offer-apply"][data-id="savings_reduce:2026-10-26"]', 700)
        oct_ = pg.evaluate("""() => { const big = document.querySelector('#scroll section[data-group="big_payment:2026-12-10"]'), gap = document.querySelector('#scroll section[data-group="gap:2026-11-01"]');
          const lim = gap ? [...gap.querySelectorAll('.var')].find(v => v.querySelector('[data-id="limit:2026-11-01"]')) : null;
          return {done: big ? ((big.querySelector('.done') || {}).innerText || '') : '', lim: lim ? lim.innerText : ''}; }""")
        check("После «Откладывать по 500 ₽»: карточка-статус копилки — «из копилки — 1 518 ₽ …, с карты — 118 482 ₽», а не «платёж спишется оттуда»",
              "Копилка покроет только часть платежа: 10\u00a0декабря из копилки\u00a0— 1\u00a0518\u00a0₽ (взносы и доход ≈\u00a018\u00a0₽, условно), с карты\u00a0— 118\u00a0482\u00a0₽." in oct_["done"] and "спишется оттуда" not in oct_["done"],
              oct_["done"].replace("\n", " ")[:220])
        check("После «Откладывать по 500 ₽»: лимит без взноса в копилку — 13 000 ₽, ≈ 93 ₽ за 9 дней, и строка, что взносы в лимит не входят",
              oct_["lim"].startswith("Кредитный лимит 13\u00a0000\u00a0₽ до 10\u00a0ноября") and "≈\u00a093\u00a0₽ за 9 дней" in oct_["lim"] and "Лимит закроет 13\u00a0000\u00a0₽ из 13\u00a0387\u00a0₽: взносы в копилку банк в лимит не включает" in oct_["lim"]
              and "Остаток не уйдёт в минус" not in oct_["lim"], oct_["lim"].replace("\n", " ")[:260])
        pg.locator('#scroll section[data-group="gap:2026-11-01"]').scroll_into_view_if_needed()
        pg.wait_for_timeout(150)
        shot(pg, "app-390-savings-reduce.png")
        collect_layout(pg, "Месяц: октябрь после «Откладывать по 500 ₽»")
        click(pg, '[data-act="view"][data-v="offers"]', 500)
        sav_item = pg.evaluate("""() => { const b = document.querySelector('#scroll [data-act="offer-cancel"][data-id="savings:2026-12-10"]'); const it = b ? b.closest('.item') : null; return it ? it.innerText : ''; }""")
        big_ctx2 = text(pg, '#scroll [data-group="big_payment:2026-12-10"] .ctx')
        lim_feed = pg.evaluate("""() => { const b = document.querySelector('#scroll [data-id="limit:2026-11-01"]'); const it = b ? b.closest('.item') : null; return it ? it.innerText : ''; }""")
        check("«Предложения»: эффект принятой копилки пересчитан — «Новых дней с минусом копилка не добавит; минус с 1 ноября есть и без неё»",
              "к платежу накопится 1\u00a0500\u00a0₽" in sav_item and "Новых дней с минусом копилка не добавит; минус с 1\u00a0ноября есть и без неё." in sav_item and "26\u00a0октября" not in sav_item, sav_item.replace("\n", " ")[:220])
        check("«Предложения» после уменьшения взноса: обучение — «до отпускных 17 декабря не хватит 63 456 ₽»; лимит 13 000 ₽ — «взносы в копилку в него не входят»",
              big_ctx2 == "Платёж больше 50\u00a0000\u00a0₽. По прогнозу до отпускных 17\u00a0декабря не хватит 63\u00a0456\u00a0₽." and "Лимит закроет 13\u00a0000\u00a0₽ из 13\u00a0387\u00a0₽: взносы в копилку в него не входят." in lim_feed,
              f"{big_ctx2} | {lim_feed.replace(chr(10), ' ')[:160]}")
        collect_layout(pg, "Предложения после «Откладывать по 500 ₽»")
        click(pg, '#scroll [data-act="offer-open"][data-id="limit:2026-11-01"]', 600)
        lsh = text(pg, "#sheet")
        click(pg, '#sheet [data-act="why"]', 200)
        lwhy = text(pg, "#sheet .why")
        check("Лист лимита при копилке: «закроет 13 000 ₽ из 13 387 ₽ — минус без взносов в копилку», минимум −387 ₽, пояснение про копилку",
              "он закроет 13\u00a0000\u00a0₽ из 13\u00a0387\u00a0₽\u00a0— минус без взносов в копилку" in lsh and "минимум −387\u00a0₽ вместо −13\u00a0387\u00a0₽" in lsh and "на сумму разрыва без взносов в копилку" in lwhy,
              lsh.replace("\n", " ")[:220])
        collect_layout(pg, "Лист лимита при копилке")
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(400)
        audit2 = pg.evaluate("() => window.__fc.audit()")
        miss2 = pg.evaluate("() => window.__fc.missing()")
        check("Сценарий копилки: аудит «аккуратно» = 0 нарушений, все тексты найдены", audit2 == [] and miss2 == [], f"audit={audit2}, missing={miss2[:5]}")
        csp_violations(pg)
        pg.close()

        # ---------- 4. Клавиатура, Esc, фокус, лист дня ----------
        pg = open_page(b, 390, 844)
        goto(pg)
        pg.keyboard.press("Tab")
        fv = pg.evaluate("""() => { const a = document.activeElement; const cs = getComputedStyle(a); return {tag: a.tagName, fv: a.matches(':focus-visible'), style: cs.outlineStyle, w: cs.outlineWidth}; }""")
        check("Фокус с клавиатуры виден (:focus-visible, обводка 2 px)", fv["fv"] and fv["style"] != "none" and fv["w"] not in ("0px", ""), json.dumps(fv))
        pg.evaluate("() => document.querySelector('button.day[data-date=\"2026-10-17\"]').focus()")
        pg.keyboard.press("Enter")
        pg.wait_for_timeout(600)
        ds = pg.evaluate("""() => ({open: document.getElementById('wrap').classList.contains('open'), text: document.getElementById('sheet').innerText, role: document.getElementById('sheet').getAttribute('role'), modal: document.getElementById('sheet').getAttribute('aria-modal')})""")
        check("Лист дня (Enter): «Много трат», расшифровка по субботам и мягкий кешбэк партнёра без кредита",
              ds["open"] and ds["role"] == "dialog" and ds["modal"] == "true" and "Много трат" in ds["text"] and "Обычно в субботу после зарплаты вы тратите ≈\u00a01\u00a0850\u00a0₽" in ds["text"] and "Кешбэк 3\u00a0%" in ds["text"] and "лимит" not in ds["text"].lower().replace("лимит трат", ""),
              ds["text"].replace("\n", " ")[:260])
        do = [e for e in events(pg) if e["name"] == "day_open"]
        check("day_open{date, character}", do and do[-1].get("date") == "2026-10-17" and do[-1].get("character") == "busy", json.dumps(do[-1:], ensure_ascii=False))
        shot(pg, "app-390-day.png")
        collect_layout(pg, "Лист дня")
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(450)
        back = pg.evaluate("""() => ({open: document.getElementById('wrap').classList.contains('open'), date: document.activeElement.dataset ? document.activeElement.dataset.date : null, fv: document.activeElement.matches(':focus-visible')})""")
        check("Esc закрывает лист, фокус возвращается на день и виден", not back["open"] and back["date"] == "2026-10-17" and back["fv"], json.dumps(back))
        click(pg, 'button.day[data-date="2026-10-17"]', 600)
        click(pg, '#sheet [data-act="offer-open"][data-id^="busy_cashback:"]', 600)
        cb = text(pg, "#sheet")
        click(pg, '#sheet [data-act="why"]', 200)
        check("Лист дня → лист кешбэка партнёра: «Бесплатно», условные параметры, «Почему я это вижу» (why_open), без кредита",
              "Кешбэк 3\u00a0% в супермаркетах-партнёрах" in cb and "Бесплатно" in cb and "условные" in cb and "offer_open" in names(pg) and "why_open" in names(pg)
              and "Кредит на повседневные траты банк не предлагает" in text(pg, "#sheet .why"), cb.replace("\n", " ")[:160])
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(400)
        # день «не хватит» → «Посмотреть варианты»
        next_month(pg)
        click(pg, 'button.day[data-date="2026-11-05"]', 600)
        sh = text(pg, "#sheet")
        check("Лист дня с минусом: остаток на конец дня и «Посмотреть варианты» — без кредита в листе", "Посмотреть варианты" in sh and "−" in sh and "Подключить лимит" not in sh, sh.replace("\n", " ")[:160])
        check("Лист 5 ноября называет карточку, к которой ведёт кнопка: «Варианты — в карточке «Денег может не хватить»»", "Варианты\u00a0— в карточке «Денег может не хватить»." in sh, sh.replace("\n", " ")[:200])
        click(pg, '#sheet [data-act="show-gap"]', 700)
        foc = pg.evaluate("() => document.activeElement.dataset ? document.activeElement.dataset.group : null")
        check("«Посмотреть варианты» закрывает лист и ведёт к карточке разрыва", foc == "gap:2026-11-01", str(foc))
        # декабрь: день внутри серии крупного платежа, разрыв без вариантов и третья потребность месяца (её карточки на «Месяце» нет)
        next_month(pg)
        dsh = {}
        for d, act in (("2026-12-12", "show-gap"), ("2026-12-21", "show-gap"), ("2026-12-27", "goto-offers")):
            if pg.evaluate("() => window.__fc.ui.view") != "month":
                click(pg, '[data-act="view"][data-v="month"]', 400)
            click(pg, f'button.day[data-date="{d}"]', 600)
            txt = text(pg, "#sheet")
            btn_ = pg.evaluate("""() => { const b = document.querySelector('#sheet .acts .btn.pri'); return b ? [b.dataset.act, b.innerText] : null; }""")
            collect_layout(pg, f"Лист дня {d}")
            click(pg, f'#sheet [data-act="{act}"]', 800)
            dsh[d] = {"text": txt, "btn": btn_, "focus": pg.evaluate("() => document.activeElement.dataset ? document.activeElement.dataset.group || null : null"), "view": pg.evaluate("() => window.__fc.ui.view")}
        d12, d21, d27 = dsh["2026-12-12"], dsh["2026-12-21"], dsh["2026-12-27"]
        check("Лист 12 декабря (серия минуса после оплаты обучения): «Варианты — в карточке «10 декабря — оплата обучения, 120 000 ₽»», кнопка ведёт к ней",
              "Варианты\u00a0— в карточке «10\u00a0декабря\u00a0— оплата обучения, 120\u00a0000\u00a0₽»." in d12["text"] and d12["btn"] == ["show-gap", "Посмотреть варианты"] and d12["focus"] == "big_payment:2026-12-10",
              json.dumps({**d12, "text": d12["text"].replace("\n", " ")[:170]}, ensure_ascii=False))
        check("Лист 21 декабря (разрыв без вариантов): «Подробности — в карточке «Денег может не хватить»» и «Подробнее» — к этой карточке",
              "Подробности\u00a0— в карточке «Денег может не хватить»." in d21["text"] and d21["btn"] == ["show-gap", "Подробнее"] and d21["focus"] == "gap:2026-12-20",
              json.dumps({**d21, "text": d21["text"].replace("\n", " ")[:170]}, ensure_ascii=False))
        check("Лист 27 декабря (карточки на «Месяце» нет, строка «Ещё 1 раз…»): «Подробности — в «Предложениях»», кнопка открывает группу 26 декабря",
              "Подробности\u00a0— в «Предложениях»." in d27["text"] and d27["btn"] == ["goto-offers", "Открыть «Предложения»"] and d27["view"] == "offers" and d27["focus"] == "gap:2026-12-26",
              json.dumps({**d27, "text": d27["text"].replace("\n", " ")[:170]}, ensure_ascii=False))
        # назад на ноябрь — дальше сценарий идёт оттуда
        click(pg, '[data-act="view"][data-v="month"]', 400)
        click(pg, '[data-act="prev"]', 300)
        # добавление вручную, настройки, «О демо», ответ API на телефоне
        click(pg, '[data-act="add-open"][data-from="fab"]', 500)
        collect_layout(pg, "Лист добавления")
        click(pg, '#addBtn', 300)
        errs = pg.evaluate("""() => ({err: document.getElementById('eName').innerText, inv: document.getElementById('fName').getAttribute('aria-invalid'), focus: document.activeElement.id})""")
        check("Добавление: ошибки под полями, aria-invalid, фокус на первом поле с ошибкой", errs["err"] == "Укажите название платежа" and errs["inv"] == "true" and errs["focus"] == "fName", json.dumps(errs, ensure_ascii=False))
        pg.fill("#fName", "Детский сад")
        pg.fill("#fAmt", "5000")
        pg.fill("#fDay", "15")
        lab = text(pg, "#addBtn")
        click(pg, "#addBtn", 600)
        check("Добавление: кнопка с суммой «Добавить платёж на 5 000 ₽», платёж в календаре, manual_add_save", lab == "Добавить платёж на 5\u00a0000\u00a0₽" and "manual_add_save" in names(pg) and "Детский сад" in text(pg, "#scroll"), lab)
        click(pg, '[data-act="settings"]', 500)
        sett = text(pg, "#sheet")
        collect_layout(pg, "Лист «Доход и привычки»")
        fc_min = "() => JSON.stringify(window.__fc.offers.fc.min)"
        m0 = pg.evaluate(fc_min)
        daily0 = pg.evaluate("() => document.getElementById('sDaily').value")
        pg.fill("#sDaily", "1500")
        click(pg, '#setForm button[type="submit"]', 600)
        ss = [e for e in events(pg) if e["name"] == "settings_save"]
        check("«Доход и привычки»: блок «Что банк узнаёт», тема, «Пересчитать прогноз» → settings_save{changed}", "Что банк узнаёт" in sett and "Тема" in sett and ss and "daily" in ss[-1].get("changed", []), json.dumps(ss[-1:], ensure_ascii=False))
        m1 = pg.evaluate(fc_min)
        # возврат к «среднему дню» (1 342 ₽) — прежний прогноз по медианам дней недели (C-30)
        click(pg, '[data-act="settings"]', 500)
        pg.fill("#sDaily", daily0)
        click(pg, '#setForm button[type="submit"]', 600)
        m2 = pg.evaluate(fc_min)
        daily_state = pg.evaluate("() => window.__fc.state.settings.daily")
        check("«Траты в день»: 1 342 → 1 500 → снова 1 342 возвращает исходный прогноз (daily = null, минимум тот же)",
              daily0 == "1342" and m1 != m0 and m2 == m0 and daily_state is None, f"{daily0}: {m0} → {m1} → {m2}; daily={daily_state}")
        click(pg, '[data-act="about"]', 500)
        collect_layout(pg, "Лист «О демо»")
        about = text(pg, "#sheet")
        click(pg, '#sheet [data-act="api-sheet"]', 600)
        api = pg.evaluate("""() => ({open: document.getElementById('wrap').classList.contains('open'), pre: (document.querySelector('#sheet pre.json') || {}).innerText || ''})""")
        check("Телефон: «О демо» → «Показать ответ API» открывает JSON отдельным листом", "Источник данных" in about and api["open"] and '"as_of": "2026-10-11"' in api["pre"] and "api_json_open" in names(pg))
        collect_layout(pg, "Лист «Ответ API»")
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(400)
        # «Банк нашёл»: подтвердить и скрыть
        click(pg, '[data-act="prev"]', 300)
        click(pg, '#scroll [data-act="rec-confirm"][data-id="cinema"]', 400)
        click(pg, '#scroll [data-act="rec-hide"][data-id="fitness"]', 400)
        click(pg, '[data-act="about"]', 500)
        sc = text(pg, "#sheet .score")
        check("«Подтвердить» и «Скрыть» в «Банк нашёл» меняют «Что банк узнаёт» (3 из 4 подтверждены)", "3 из 4 подтверждены" in sc and {"recurring_confirm", "recurring_hide"} <= set(names(pg)), sc.replace("\n", " ")[:120])
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(300)
        # отказ от лимита: «Не сейчас» → «Лимит скрыт» и пауза кредита
        lim_id = pg.evaluate("""() => (document.querySelector('#scroll [data-act="offer-decline"][data-id^="limit:"]') || {dataset: {}}).dataset.id || ''""")
        click(pg, f'#scroll [data-act="offer-decline"][data-id="{lim_id}"]', 500)
        hid = text(pg, f'#scroll section[data-group="gap:{lim_id[6:]}"]')
        check("«Не сейчас»: строка «Лимит скрыт» и «Вернуть лимит», другой кредит на «Месяце» не появляется", "Лимит скрыт" in hid and "Вернуть лимит" in hid and not credit_on_screen(pg) and "offer_decline" in names(pg))
        # ручной режим и возврат к API
        click(pg, '[data-act="about"]', 500)
        click(pg, '#sheet [data-act="source"][data-v="manual"]', 600)
        man = text(pg, "#scroll")
        click(pg, '#scroll [data-act="source"][data-v="api"]', 50)
        sk2 = pg.evaluate("() => document.querySelectorAll('#scroll .sk').length")
        pg.wait_for_selector('#scroll[aria-busy="false"] .hero', timeout=6000)
        pg.wait_for_timeout(300)
        nm = names(pg)
        check("Переключатель источника: ручной ввод беднее (плашка, без «Банк нашёл»), возврат — снова скелетон и api_loaded",
              "Ручной ввод" in man and "Банк нашёл регулярные платежи" not in man and sk2 >= 4 and nm.count("api_loaded") == 2 and nm.count("data_source_switch") == 2)
        ev = events(pg)
        need = {"api_request", "api_loaded", "view_open", "month_open", "day_open", "recurring_confirm", "recurring_hide", "gap_warning_shown", "offer_shown", "offer_open",
                "offer_decline", "why_open", "api_json_open", "data_source_switch", "manual_add_open", "manual_add_save", "settings_save", "scoring_block_view"}
        have = {e["name"] for e in ev}
        shape = all(isinstance(e.get("ts"), str) and re.match(r"\d{4}-\d\d-\d\dT", e["ts"]) for e in ev)
        shown_ok = all({"offer_id", "kind", "trigger", "screen", "group", "cost_rub", "amount"} <= set(e) for e in ev if e["name"] == "offer_shown")
        check("window.__fcEvents наполняется каноническими событиями {name, ts, …}", need <= have and shape and shown_ok, f"нет: {sorted(need - have)}")
        audit = pg.evaluate("() => window.__fc.audit()")
        miss = pg.evaluate("() => window.__fc.missing()")
        check("Аудит «аккуратно» по журналу сеанса = 0 нарушений; все тексты найдены в copy.md", audit == [] and miss == [], f"audit={audit}, missing={miss[:5]}")
        csp_violations(pg)
        pg.close()

        # ---------- 5. Десктоп 1440×900: рамка телефона, панель, ответ API ----------
        pg = open_page(b, 1440, 900)
        goto(pg)
        pg.wait_for_timeout(900)
        shot(pg, "app-1440x900.png")
        lay = pg.evaluate("""() => { const d = document.querySelector('.device').getBoundingClientRect(), p = document.querySelector('.intro').getBoundingClientRect(), a = document.querySelector('.app').getBoundingClientRect();
          return {device: [Math.round(d.width), Math.round(d.height)], app: Math.round(a.width), panel: [Math.round(p.width), Math.round(p.height)], left: p.right <= d.left, info: getComputedStyle(document.querySelector('[data-act=about]')).display,
            forms: window.__fcCharForms, legend: [...document.querySelectorAll('.cal .legend b')].map(b => b.textContent)}; }""")
        check("1440×900: рамка телефона (приложение 390 px, как на телефоне) и левая панель видны, «О демо» на десктопе скрыта",
              lay["device"][0] == 412 and lay["app"] == 390 and lay["device"][1] >= 800 and lay["panel"][0] >= 300 and lay["left"] and lay["info"] == "none", json.dumps({k: lay[k] for k in ("device", "app", "panel", "left", "info")}))
        check("1440×900: в сетке основная подпись «платёж», в легенде — «платёж от 5 000 ₽» (запасная «счёт» не нужна)",
              lay["forms"].get("payment") == "grid" and "платёж от 5\u00a0000\u00a0₽" in lay["legend"], json.dumps(lay["forms"], ensure_ascii=False))
        ptry = text(pg, "#pTry")
        check("«Что попробовать», п. 4: без «и накопления», пока «Отложить из отпускных» не предлагается", "только услуги партнёров, без кредита" in ptry and "и накопления" not in ptry, ptry.replace("\n", " ")[-140:])
        pscore = text(pg, "#pScore")
        check("«Что банк узнаёт» в панели: 2 из 5, 15 из 15 · 100 %, 6 из 6 — без обещаний одобрения",
              "2 из 5 подтверждены" in pscore and "15 из 15 · 100\u00a0%" in pscore and "6 из 6 выплат" in pscore and "Решение по кредиту банк принимает отдельно" in pscore and not re.search(r"одобр|гарант", pscore, re.I), pscore.replace("\n", " ")[:200])
        cnt = text(pg, "#pCounter")
        check("Панель: счётчик событий для метрик и «Нарушений правила «аккуратно»: 0»", re.search(r"Событий в журнале: \d+", cnt) and "Нарушений правила «аккуратно»: 0" in cnt and "не результаты пилота" in cnt, cnt.replace("\n", " ")[:160])
        click(pg, "#apiBtn", 500)
        ap_ = pg.evaluate("""() => ({hidden: document.getElementById('apiPanel').hidden, exp: document.getElementById('apiBtn').getAttribute('aria-expanded'), btn: document.getElementById('apiBtn').innerText,
          pre: document.querySelector('#apiPanel pre').innerText.slice(0, 400), font: getComputedStyle(document.querySelector('#apiPanel pre')).fontSize, maxh: getComputedStyle(document.querySelector('#apiPanel pre')).maxHeight})""")
        check("«Показать ответ API» раскрывает JSON (2 пробела, 12 px, прокрутка) и меняет кнопку на «Скрыть ответ API»",
              not ap_["hidden"] and ap_["exp"] == "true" and ap_["btn"] == "Скрыть ответ API" and '\n  "meta": {' in ap_["pre"] and ap_["font"] == "12px" and "api_json_open" in names(pg), json.dumps({k: ap_[k] for k in ("btn", "font", "maxh")}, ensure_ascii=False))
        shot(pg, "app-1440-api.png")
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(200)
        check("Esc скрывает панель с ответом API", pg.evaluate("() => document.getElementById('apiPanel').hidden"))
        r = pg.evaluate(JS_DEMO_CHECKS, False)
        check("1440×900: нет горизонтальной прокрутки и обрезанного текста", not r["hscroll"] and not r["clipped"], json.dumps(r, ensure_ascii=False)[:300])
        DASH.extend(f"1440: {s}" for s in pg.evaluate(JS_DASH))
        csp_violations(pg)
        pg.close()

        # ---------- 6. Ошибка загрузки (?api=fail) и повтор ----------
        pg = open_page(b, 390, 844)
        pg.goto(URL + "?api=fail", wait_until="domcontentloaded")
        pg.wait_for_selector("#scroll .err-card", timeout=6000)
        err = text(pg, "#scroll .err-card")
        collect_layout(pg, "Ошибка загрузки")
        click(pg, '#scroll [data-act="retry"]', 50)
        pg.wait_for_selector('#scroll[aria-busy="false"] .hero', timeout=6000)
        nm = names(pg)
        check("?api=fail: карточка ошибки с «Повторить» и «Заполнить вручную»; повтор загружает данные (api_error → api_request → api_loaded)",
              "Не удалось получить данные из банка" in err and "Заполнить вручную" in err and nm[:4] == ["api_request", "api_error", "api_request", "api_loaded"], str(nm[:6]))
        csp_violations(pg)
        pg.close()

        # ---------- 8. Без сети: офлайн, CSP, встроенный шрифт, pdf.js в Blob-воркере ----------
        pdf_b64 = make_pdf()
        logs = []
        octx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=1, offline=True)
        pg = watch(octx.new_page(), "офлайн")
        pg.on("console", lambda m: logs.append(m.text))
        goto(pg)
        f = pg.evaluate(JS_FONTS)
        check("Без сети (offline): приложение открывается с диска, Manrope встроен (data:, все подмножества loaded) и применён",
              f["manrope"] and all(x == "loaded" for x in f["manrope"]) and f["check"] and f["used"] == "Manrope", json.dumps({k: f[k] for k in ("manrope", "check", "used")}))
        csp = f["csp"]
        check("CSP в <meta>: default-src 'none'; скрипты только по хешам (без unsafe-inline и unsafe-eval); connect-src — 'self' blob: data: и адрес оболочки",
              "default-src 'none'" in csp and "unsafe-eval" not in csp and re.search(r"script-src (?:'sha256-[A-Za-z0-9+/=]+' ?)+;", csp)
              and "connect-src 'self' blob: data: https://appassets.androidplatform.net;" in csp, csp[:150])
        r = pg.evaluate(JS_PDF, pdf_b64)
        fake = [x for x in logs if "fake worker" in x.lower()]
        check("pdf.js с диска (file://): встроенная библиотека 3.11.174, текст PDF извлечён в Blob-воркере (готовый порт), без запасного режима",
              r.get("text", "").startswith("Statement 2026-10-11") and r.get("worker") == "port:Worker" and r.get("version") == "3.11.174" and not fake and not r.get("error"), json.dumps(r, ensure_ascii=False))
        csp_violations(pg)
        octx.close()
        srv, base = start_server()
        try:
            logs.clear()
            pg = watch(b.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=1), "localhost", local=(base,))
            pg.on("console", lambda m: logs.append(m.text))
            pg.goto(base + "/index.html", wait_until="domcontentloaded")
            pg.wait_for_selector('#scroll[aria-busy="false"] .hero', timeout=6000)
            r = pg.evaluate(JS_PDF, pdf_b64)
            fake = [x for x in logs if "fake worker" in x.lower()]
            check("pdf.js по http://127.0.0.1 (источник как у оболочки и установленного приложения): Blob-воркер по workerSrc, текст извлечён",
                  r.get("text", "").startswith("Statement 2026-10-11") and r.get("worker") == "src:Worker" and r.get("src") == "blob:" and not fake and not r.get("error"), json.dumps(r, ensure_ascii=False))
            csp_violations(pg)
            pg.close()
        finally:
            srv.shutdown()

        # ---------- 7. Вёрстка на 390×844 по всем экранам и листам ----------
        bad = []
        for res, label in LAYOUT:
            for k in ("small_text", "small_targets", "clipped"):
                for item in res[k]:
                    bad.append(f"{label}: {k}: {item}")
            if res["hscroll"]:
                bad.append(f"{label}: горизонтальная прокрутка {res['hscroll']}")
        check(f"390×844: текст ≥ 12 px, кнопки ≥ 40 px, ничего не обрезано — {len(LAYOUT)} экранов и листов", not bad, "; ".join(bad[:8]))
        check(f"Перед «—» неразрывный пробел: в тексте, aria-label и заголовке — {len(LAYOUT)} экранов и листов и панель 1440 px (C-41)", not DASH, "; ".join(DASH[:6]))
        check("Ни одной ошибки консоли, ни одного сетевого запроса и нарушения CSP за все сценарии", not CONSOLE, "; ".join(CONSOLE[:5]))
        b.close()

    ok = sum(RESULTS)
    print(f"\nИтог: {ok} из {len(RESULTS)} пунктов PASS" + ("" if ok == len(RESULTS) else " — есть FAIL"))
    sys.exit(0 if ok == len(RESULTS) else 1)


if __name__ == "__main__":
    main()
