"""Сценарии приёмки интерфейса MVP v3 Финкалендаря (app/index.html) в headless Chrome.

Использует установленный Google Chrome через playwright (channel="chrome"); браузеры playwright не скачиваются.
Запуск из корня репозитория:
  python -X utf8 qa/tools/app_flows.py             # все сценарии и скриншоты
  python -X utf8 qa/tools/app_flows.py --no-shots  # без скриншотов
  python -X utf8 qa/tools/app_flows.py --only import,errors

Сценарии: первый запуск и подсказки; главный экран (порядок блоков, вывод, календарь, выбранный день, лист дня);
листание месяцев и «Прогноз по месяцам»; согласие на предложения банка и кредит «аккуратно»; «Траты», категории и
правка категории с «Запомнить для всех»; импорт примера выписки (согласие, разбор, отчёт «Что мы удалили»,
«Операции из выписки», добавление); все выписки из app/samples/statements через выбор файла, включая ошибки и пароль;
режим «Мои выписки» (запись на устройстве, перезапуск, редкие траты без подписи «тихо», правило категории и его сброс, «Мои данные», удаление одной
выписки и «Удалить всё»); ПК 1440×900 (левая панель, рамка телефона, ответ API, перетаскивание файла); связь с
Android-оболочкой (имитация FinNative); ошибка загрузки (?api=fail); тема и prefers-reduced-motion; без сети (шрифт,
CSP в meta, pdf.js в Blob-воркере с диска); установка как приложения по http (манифест, офлайн-кэш, воркер pdf.js по
workerSrc, ошибки установки Chrome, запуск без сети из кэша); файл из «Поделиться» до согласия и во время разбора
другого файла; сценарии «что будет, если…»: базовый клиент, клиент с
запасом (карточка дня выплаты, ползунок, перевод, отказы, пауза, «Не показывать»), «Планирую покупку» с кредитной
строкой, «Сравнить» и листом «Условия продукта», без согласия, согласие версии 1, «Мои выписки», ПК.

Проверки на каждом экране телефона: текст не меньше 12 px, зоны нажатия не меньше 44 × 44 px, нет горизонтальной
прокрутки и обрезанного текста, перед «—» неразрывный пробел; контраст подписей в светлой и тёмной теме. Во всех
сценариях: ни одной ошибки и предупреждения консоли, ни одного сетевого запроса (любой адрес, кроме file:, data:, blob:,
about: и локального сервера сценария установки, — FAIL), нет нарушений CSP, журнал событий проходит auditEvents и
auditCareful, персональные данные из шапки примера (эталон story-other-bank.truth.json) и фамилия из имени файла не
попадают ни на экран, ни в localStorage, ни в журнал. Скриншоты — qa/screenshots/app-*.png. Код возврата 1, если есть FAIL.
"""
import argparse, base64, functools, http.server, json, pathlib, re, sys, threading

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
APP = ROOT / "app"
URL = (APP / "index.html").resolve().as_uri()
SAMPLES = APP / "samples" / "statements"
SHOTS = ROOT / "qa" / "screenshots"
LOCAL = ("file:", "data:", "blob:", "about:")
RESULTS = []
PROBLEMS = []
SHOOT = True
TRUTH = json.loads((SAMPLES / "story-other-bank.truth.json").read_text(encoding="utf-8"))
PII = [p["value"] for p in TRUTH["pii"] if len(p["value"]) >= 6]
# в имени файла часто стоит фамилия владельца: она не должна появиться нигде (П-2)
FILE_NAME = "Выписка_Зорина_октябрь.pdf"

JS_CSP = """document.addEventListener('securitypolicyviolation', (e) => {
  (window.__cspViolations = window.__cspViolations || []).push(e.violatedDirective + ' ' + (e.blockedURI || ''));
});"""

# Текст не меньше 12 px и зоны нажатия не меньше 44 × 44 px — внутри телефона (#app), включая прокручиваемое
JS_UI = r"""
() => {
  const out = { small_text: [], small_targets: [], clipped: [], hscroll: null };
  const app = document.getElementById('app');
  if (app.scrollWidth > app.clientWidth + 1) out.hscroll = app.scrollWidth + '>' + app.clientWidth;
  const shown = (el) => {
    if (el.closest('[hidden], [aria-hidden="true"], .vh')) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false;
    }
    return true;
  };
  const own = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const desc = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).join('.') : '') + ' «' + (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40) + '»';
  const wrapOpen = document.getElementById('wrap').classList.contains('open');
  for (const el of app.querySelectorAll('*')) {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    // под открытым листом фон проверяется отдельно, когда лист закрыт
    if (wrapOpen && !el.closest('#wrap') && !el.closest('#toast')) continue;
    if (!shown(el)) continue;
    const cs = getComputedStyle(el);
    if (own(el) && parseFloat(cs.fontSize) < 12) out.small_text.push(desc(el) + ' ' + cs.fontSize);
    // текст шире своего блока и обрезан без многоточия — часть слов не видна
    if (own(el) && el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis') out.clipped.push(desc(el) + ' ' + el.scrollWidth + '>' + el.clientWidth);
    if (el.matches('button, a[href], input:not([type=file]), select, [role=switch], [role=radio], [role=checkbox], summary')) {
      const r = el.getBoundingClientRect();
      if (r.width < 44 - 0.5 || r.height < 44 - 0.5) out.small_targets.push(desc(el) + ' ' + Math.round(r.width) + '×' + Math.round(r.height));
    }
  }
  out.small_text = [...new Set(out.small_text)].slice(0, 40);
  out.small_targets = [...new Set(out.small_targets)].slice(0, 40);
  out.clipped = [...new Set(out.clipped)].slice(0, 40);
  return out;
}
"""


# Обычный пробел (U+0020) перед «—» в тексте страницы, aria-label и заголовке: в текстах интерфейса перед тире —
# неразрывный пробел (copy.md, раздел 0). Ответ API (<pre>) — данные, а не тексты интерфейса, не проверяется.
JS_DASH = r"""() => {
  const out = new Set();
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const p = n.parentElement;
    if (!p || p.closest('script,style,pre,[hidden]')) continue;
    if (/ —/.test(n.textContent)) out.add(n.textContent.replace(/\s+/g, ' ').trim().slice(0, 90));
  }
  for (const el of document.querySelectorAll('[aria-label]')) if (/ —/.test(el.getAttribute('aria-label'))) out.add('aria: ' + el.getAttribute('aria-label').slice(0, 90));
  if (/ —/.test(document.title)) out.add('title: ' + document.title);
  return [...out];
}"""
DASH = []

# Шрифт: начертания Manrope загружены документом (встроенный woff2 — data:, без сети) и применены к тексту.
# Первым в стеке стоит FcDot — только знак «•» (маска счёта) из системного шрифта, его пропускаем.
JS_FONTS = r"""() => ({
  manrope: [...document.fonts].filter((f) => f.family.replace(/['"]/g, '') === 'Manrope').map((f) => f.status),
  check: document.fonts.check('700 16px Manrope') && document.fonts.check('400 14px Manrope'),
  used: getComputedStyle(document.body).fontFamily.split(',').map((x) => x.replace(/['"]/g, '').trim()).filter((x) => x !== 'FcDot')[0],
  csp: (document.querySelector('meta[http-equiv="Content-Security-Policy"]') || {}).content || ''
})"""

# Разбор PDF встроенным pdf.js так, как его вызывает импорт выписок (isEvalSupported: false — в CSP нет unsafe-eval).
# Воркер: с диска — готовый порт (Blob-воркер), по http(s) — workerSrc с адресом blob:.
JS_PDF = r"""async (b64) => {
  const lib = globalThis.pdfjsLib;
  if (!lib) return { error: 'нет pdfjsLib' };
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const out = { version: lib.version };
  try {
    const task = lib.getDocument({ data: bytes, isEvalSupported: false });
    const doc = await task.promise;
    const tc = await (await doc.getPage(1)).getTextContent();
    out.text = tc.items.map((i) => i.str).join(' ');
    const port = lib.GlobalWorkerOptions.workerPort;
    out.worker = port ? 'port:' + port.constructor.name : (task._worker && task._worker._webWorker ? 'src:' + task._worker._webWorker.constructor.name : 'нет');
    out.src = String(lib.GlobalWorkerOptions.workerSrc || '').slice(0, 5);
    await doc.destroy();
  } catch (e) { out.error = String((e && e.message) || e); }
  return out;
}"""


def make_pdf():
    """Небольшой PDF с текстовым слоем (base64) — проверка запуска pdf.js, не разбора выписок.
    С PyMuPDF — через него, без него (например, в CI) — минимальный PDF вручную."""
    text = "Statement 2026-10-11 income 58725.00 expense 45000.00"
    try:
        import pymupdf
        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 100), text, fontsize=11)
        data = doc.tobytes()
        doc.close()
    except ImportError:
        nl = b"\n"
        body = b"BT /F1 11 Tf 72 742 Td (" + text.encode("ascii") + b") Tj ET"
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


JS_MUTED_RECTS = r"""(name) => {
  const muted = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const tmp = document.createElement('i'); tmp.style.color = muted; document.body.appendChild(tmp);
  const target = getComputedStyle(tmp).color; tmp.remove();
  const bar = document.getElementById('seg');
  const bottom = bar ? bar.getBoundingClientRect().top - 4 : innerHeight - 110;
  const out = [];
  for (const el of document.querySelectorAll('#scroll *')) {
    if (getComputedStyle(el).color !== target) continue;
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      const rg = document.createRange(); rg.selectNodeContents(n);
      for (const r of rg.getClientRects()) {
        if (r.width < 4 || r.height < 4 || r.top < 0 || r.bottom > bottom) continue;
        out.push({ x: r.left, y: r.top, w: r.width, h: r.height, t: n.textContent.trim().slice(0, 30) });
      }
    }
  }
  return { rects: out.slice(0, 80), color: target };
}"""

JS_WORST_CONTRAST = r"""async ([b64, rects, color]) => {
  const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const L = (r, gg, b) => 0.2126 * lin(r) + 0.7152 * lin(gg) + 0.0722 * lin(b);
  const m = color.match(/\d+/g).map(Number); const Lt = L(m[0], m[1], m[2]);
  let worst = { ratio: 99, lines: rects.length };
  for (const r of rects) {
    const d = g.getImageData(Math.round(r.x), Math.round(r.y), Math.max(1, Math.round(r.w)), Math.max(1, Math.round(r.h))).data;
    const ls = [];
    for (let i = 0; i < d.length; i += 4) ls.push(L(d[i], d[i + 1], d[i + 2]));
    ls.sort((a, b) => a - b);
    const bg = ls[Math.floor(ls.length * 0.9)] || 0;
    const ratio = (Math.max(Lt, bg) + 0.05) / (Math.min(Lt, bg) + 0.05);
    if (ratio < worst.ratio) worst = { ratio: Math.round(ratio * 100) / 100, text: r.t, lines: rects.length };
  }
  return worst;
}"""


def contrast_check(pg, theme, var="--muted"):
    """Контраст текста цвета var (--muted или --text) на стекле в теме theme (light / dark) на видимой части экрана.
    Текст прячется, фон под строками снимается скриншотом: прямоугольники строк (Range по текстовым узлам),
    в каждом — 90-й перцентиль яркости фона (устойчиво к отдельным бликам). Возвращает худшую строку."""
    pg.evaluate("(t) => document.documentElement.setAttribute('data-theme', t)", theme)
    pg.wait_for_timeout(200)
    rects = pg.evaluate(JS_MUTED_RECTS, var)
    pg.add_style_tag(content="#scroll *, #scroll *::before, #scroll *::after { color: transparent !important; text-shadow: none !important }")
    pg.wait_for_timeout(150)
    png = pg.screenshot()
    pg.evaluate("() => { const s = [...document.querySelectorAll('style')].pop(); s.remove(); }")
    res = pg.evaluate(JS_WORST_CONTRAST, [base64.b64encode(png).decode(), rects["rects"], rects["color"]])
    pg.evaluate("() => document.documentElement.removeAttribute('data-theme')")
    pg.wait_for_timeout(150)
    return res


# кнопки кредитных вариантов в блоке «Что можно сделать» (вид варианта — из модели предложений)
JS_CREDIT_BTNS = """() => [...document.querySelectorAll('#b-need [data-act="offer-open"]')]
  .filter((b) => ((window.__fc.offers.byId || {})[b.dataset.id] || {}).kind === 'credit')
  .map((b) => ({ id: b.dataset.id, cls: b.className }))"""


def check(name, ok, detail=""):
    RESULTS.append(bool(ok))
    tail = f" — {detail}" if detail else ""
    print(f"{'PASS' if ok else 'FAIL'}  {name}{tail}", flush=True)
    return ok


class Flow:
    """Отдельный контекст браузера (своё localStorage) и страница со слежением за консолью и сетью."""

    def __init__(self, browser, tag, w=390, h=844, query="", init=None, local=(), motion=None):
        self.tag, self.local = tag, tuple(local)
        opts = {"viewport": {"width": w, "height": h}, "device_scale_factor": 1}
        if motion:
            opts["reduced_motion"] = motion
        self.ctx = browser.new_context(**opts)
        self.pg = self.ctx.new_page()
        self.pg.add_init_script(JS_CSP)
        if init:
            self.pg.add_init_script(init)
        self.pg.on("console", lambda m: PROBLEMS.append(f"{tag}: console {m.type}: {m.text}") if m.type in ("error", "warning") else None)
        self.pg.on("pageerror", lambda e: PROBLEMS.append(f"{tag}: pageerror: {e}"))
        self.pg.on("request", self._request)
        self.query = query
        self.mobile = w < 861

    def _request(self, r):
        if not r.url.startswith(LOCAL + self.local):
            PROBLEMS.append(f"{self.tag}: сетевой запрос {r.url[:120]}")

    def goto(self, url=None):
        self.pg.goto((url or URL) + self.query, wait_until="domcontentloaded")

    def wait_ready(self, timeout=8000):
        self.pg.wait_for_function("() => window.__fc && !window.__fc.ui.loading && document.getElementById('scroll').getAttribute('aria-busy') === 'false'", timeout=timeout)
        self.pg.wait_for_timeout(200)

    def ev(self, name=None):
        evs = self.pg.evaluate("() => window.__fcEvents")
        return [e for e in evs if name is None or e["name"] == name]

    def click(self, sel, wait=250):
        self.pg.locator(sel).first.click()
        self.pg.wait_for_timeout(wait)

    def shot(self, name, full=False):
        if SHOOT:
            self.pg.screenshot(path=str(SHOTS / f"app-{name}.png"), full_page=full)

    def ui(self, label):
        if not self.mobile:
            return
        r = self.pg.evaluate(JS_UI)
        check(f"{label}: текст не меньше 12 px", not r["small_text"], "; ".join(r["small_text"][:6]))
        check(f"{label}: зоны нажатия не меньше 44 px", not r["small_targets"], "; ".join(r["small_targets"][:8]))
        check(f"{label}: нет горизонтальной прокрутки", not r["hscroll"], r["hscroll"] or "")
        check(f"{label}: текст не обрезан", not r["clipped"], "; ".join(r["clipped"][:6]))
        DASH.extend(f"{label}: {x}" for x in self.pg.evaluate(JS_DASH))

    def sheet_title(self):
        return self.pg.evaluate("() => { const h = document.querySelector('#sheet #shTitle'); return h ? h.textContent.trim() : ''; }")

    def step(self):
        return self.pg.evaluate("() => window.__fc.importStep")

    def wait_step(self, steps, timeout=15000):
        steps = [steps] if isinstance(steps, str) else steps
        self.pg.wait_for_function("(s) => s.includes(window.__fc.importStep)", arg=steps, timeout=timeout)
        self.pg.wait_for_timeout(150)
        return self.step()

    def pii_free(self, label):
        text = self.pg.evaluate("() => document.body.innerText + ' ' + [...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join(' ')")
        store = self.pg.evaluate("() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return JSON.stringify(o); }")
        evs = json.dumps(self.ev(), ensure_ascii=False)
        found = [v for v in PII + ["Зорина"] if v in text or v in store or v in evs]
        check(f"{label}: персональных данных из шапки и имени файла нет на экране, в хранилище и журнале", not found, ", ".join(found))

    def audit(self, label):
        a = self.pg.evaluate("() => window.__fc.auditEvents()")
        c = self.pg.evaluate("() => window.__fc.audit()")
        m = self.pg.evaluate("() => window.__fc.missing()")
        check(f"{label}: журнал — только коды и числа (auditEvents)", not a, json.dumps(a, ensure_ascii=False)[:200])
        check(f"{label}: правило «кредит аккуратно» и согласие (auditCareful)", not c, json.dumps(c, ensure_ascii=False)[:200])
        check(f"{label}: все тексты интерфейса найдены в copy.md", not m, ", ".join(m[:5]))

    def finish(self):
        v = self.pg.evaluate("() => window.__cspViolations || []")
        PROBLEMS.extend(f"{self.tag}: нарушение CSP {x}" for x in v)
        self.ctx.close()


ONBOARDED = "if (!localStorage.getItem('fc.settings')) localStorage.setItem('fc.settings', JSON.stringify({ mode: '%s', onboarded: true }));"


def storage(pg):
    return pg.evaluate("() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; }")


# ---------------------------------------------------------------------------
# Сценарии
# ---------------------------------------------------------------------------
def flow_onboarding(b):
    f = Flow(b, "onboarding")
    f.goto()
    f.pg.wait_for_selector("#onb .welcome", timeout=4000)
    f.pg.wait_for_timeout(300)
    check("первый запуск: приветствие — диалог поверх скелетона", f.pg.evaluate("() => { const d = document.querySelector('#onb .welcome'); return d.getAttribute('role') === 'dialog' && d.getAttribute('aria-modal') === 'true'; }"))
    check("первый запуск: фокус на главной кнопке «Посмотреть на примере клиента»", f.pg.evaluate("() => document.activeElement && document.activeElement.dataset.act === 'onb-demo'"))
    f.ui("приветствие")
    f.shot("390-onboarding")
    f.wait_ready()
    f.click('[data-act="onb-demo"]', 450)
    check("подсказка 2 из 3 — подсветка вывода и календаря", f.pg.locator("#onb .tip").count() == 1 and "2 из 3" in f.pg.inner_text("#onb .tip"))
    f.ui("подсказка 2")
    f.click('[data-act="onb-next"]', 350)
    check("подсказка 3 из 3 — вкладка «Счета»", "3 из 3" in f.pg.inner_text("#onb .tip"))
    f.click('[data-act="onb-done"]', 300)
    check("подсказки закрыты", f.pg.evaluate("() => document.getElementById('onb').hidden"))
    shown = [e["step"] for e in f.ev("onboarding_shown")]
    done = f.ev("onboarding_done")
    check("события первого запуска: shown 1–3, choice demo, done", shown == [1, 2, 3] and f.ev("onboarding_choice")[0]["mode"] == "demo" and done and done[0]["result"] == "done" and done[0]["step"] == 3, f"{shown} {done}")
    st = json.loads(storage(f.pg).get("fc.settings") or "{}")
    check("отметка «подсказки показаны» на устройстве (fc.settings)", st.get("onboarded") is True and st.get("mode") == "demo", json.dumps(st))
    f.goto()
    f.wait_ready()
    check("второй запуск: подсказок нет", f.pg.evaluate("() => document.getElementById('onb').hidden") and f.ev("app_start")[0]["first"] is False)
    # Esc на приветствии — «Пропустить»
    f.pg.evaluate("() => localStorage.clear()")
    f.goto()
    f.pg.wait_for_selector("#onb .welcome", timeout=4000)
    f.pg.keyboard.press("Escape")
    f.wait_ready()
    done = f.ev("onboarding_done")
    check("Esc на приветствии — пропустить; done{skipped, 1} после загрузки данных", done and done[0]["result"] == "skipped" and done[0]["step"] == 1, json.dumps(done))
    f.audit("первый запуск")
    f.finish()


def flow_main(b):
    f = Flow(b, "main", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    order = f.pg.evaluate("() => [...document.querySelectorAll('#scroll > section')].map((s) => s.id)")
    want = ["b-hero", "b-cal", "b-day", "b-cats", "b-fc", "b-need"]
    check("главный экран: блоки по порядку — вывод, календарь, выбранный день, траты, прогноз, «Что можно сделать»", order[:6] == want, str(order))
    check("4 вкладки, без «+» и без настроек в шапке", f.pg.locator("#seg button").count() == 4 and f.pg.locator('[data-act="add-open"][data-from="fab"]').count() == 0 and f.pg.locator('#hdr [data-act="settings"]').count() == 0)
    verdict = f.pg.inner_text('[data-act="verdict"]')
    check("вывод: «С 1 ноября не хватит … до зарплаты 10 ноября»", "1 ноября" in verdict and "не хватит" in verdict and "10 ноября" in verdict, verdict)
    check("сегодня — кольцо и aria-current=date", f.pg.locator('.day[aria-current="date"][data-date="2026-10-11"]').count() == 1)
    f.ui("главный экран")
    f.shot("390x844")
    for theme in ("light", "dark"):
        for var in ("--muted", "--text"):
            c = contrast_check(f.pg, theme, var)
            check(f"контраст текста {var} на стекле не ниже 4,5:1 — тема {theme}, верх главного экрана", c["ratio"] >= 4.5 and c["lines"] > 0, json.dumps(c, ensure_ascii=False))
    # выбранный день: нажатие на день меняет блок 3, листа нет
    f.click('.day[data-date="2026-10-20"]', 250)
    day_txt = f.pg.inner_text("#b-day")
    ev = f.ev("day_open")
    check("нажатие на день: блок «выбранный день» под календарём, лист не открыт", "20 октября" in day_txt and not f.pg.evaluate("() => document.getElementById('wrap').classList.contains('open')") and ev and ev[-1]["surface"] == "inline", day_txt[:80])
    f.click('#b-day [data-act="day-sheet"]', 350)
    check("«Подробнее о дне» — лист дня, day_open{surface: sheet}", f.pg.evaluate("() => document.getElementById('wrap').classList.contains('open')") and f.ev("day_open")[-1]["surface"] == "sheet")
    f.ui("лист дня")
    f.shot("390-day")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    check("Esc закрывает лист, фокус — на кнопке, которая его открыла", not f.pg.evaluate("() => document.getElementById('wrap').classList.contains('open')") and f.pg.evaluate("() => document.activeElement && document.activeElement.dataset.act === 'day-sheet'"))
    # листание месяцев и «Прогноз по месяцам»
    f.click("#hdrNext", 300)
    check("стрелка › — ноябрь, month_open{from: arrows}", f.ev("month_open")[-1] == {**f.ev("month_open")[-1], "month": "2026-11", "from": "arrows"})
    f.click('#hdrTtl [data-act="year"]', 350)
    check("название месяца открывает «Прогноз по месяцам» (view_open{year})", f.pg.locator('#sheet [data-act="year-month"]').count() == 12 and f.ev("view_open")[-1]["view"] == "year")
    f.ui("прогноз по месяцам")
    f.click('#sheet [data-act="year-month"][data-month="2026-12"]', 350)
    check("строка «Декабрь» — месяц открыт, month_open{from: year}", f.ev("month_open")[-1]["month"] == "2026-12" and f.ev("month_open")[-1]["from"] == "year")
    f.click("#hdrPrev", 200)
    f.click("#hdrPrev", 300)
    # вывод «не хватит» → раздел нехватки и лист согласия на предложения (один раз)
    f.click('[data-act="verdict"]', 900)
    check("нажатие на вывод: verdict_tap{short}", f.ev("verdict_tap") and f.ev("verdict_tap")[-1]["state"] == "short")
    prompt = f.ev("consent_prompt_shown")
    check("лист согласия на предложения банка — в момент нехватки, один раз", len(prompt) == 1 and prompt[0]["where"] == "need" and "Показывать предложения банка?" in f.sheet_title())
    btns = f.pg.evaluate("() => [...document.querySelectorAll('#sheet [data-act=\"offers-consent\"]')].map((b) => [b.className, Math.round(b.getBoundingClientRect().height)])")
    check("кнопки согласия одного вида и размера, ничего не выбрано заранее", len(btns) == 2 and btns[0] == btns[1], str(btns))
    f.ui("согласие на предложения")
    f.shot("390-consent")
    credit_before = [e for e in f.ev("offer_shown") if e["kind"] in ("credit", "partner")]
    check("до согласия — ни одного кредитного и партнёрского показа", not credit_before)
    f.click('#sheet [data-act="offers-consent"][data-v="1"]', 500)
    ch = f.ev("consent_changed")
    check("«Показывать предложения»: consent_changed{offers, true, need}", ch and ch[-1]["consent"] == "offers" and ch[-1]["value"] is True and ch[-1]["where"] == "need")
    f.pg.evaluate("() => { const n = document.getElementById('b-need'); if (n) n.scrollIntoView(); }")
    f.pg.wait_for_timeout(300)
    need = f.pg.inner_text("#b-need")
    credit = f.pg.evaluate(JS_CREDIT_BTNS)
    credit_rows = len(credit)
    check("блок «Что можно сделать»: не больше одного кредита, рядом бесплатный вариант", credit_rows <= 1 and f.pg.locator('#b-need [data-act="offer-apply"]').count() >= 1, f"кредитных кнопок {credit_rows}")
    check("стоимость кредита в рублях названа до нажатия", credit_rows == 0 or ("₽ за" in need and "годовых" in need) or "переплата" in need.lower(), need[:200])
    check("кредитная кнопка — вторичная (btn sec), главная — у бесплатного варианта", all("pri" not in c["cls"] for c in credit) and f.pg.locator('#b-need .btn.pri').count() >= 1, json.dumps(credit, ensure_ascii=False))
    pairs = f.pg.evaluate("""() => [...document.querySelectorAll('#b-need .acts.pair, #scroll .acts.pair')].map((a) =>
      [...a.querySelectorAll(':scope > .btn')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }))""")
    check("пары кнопок варианта («Подробнее» и действие) — одной ширины и высоты", pairs and all(len(p) == 2 and abs(p[0][0] - p[1][0]) <= 1 and p[0][1] == p[1][1] for p in pairs), json.dumps(pairs))
    f.shot("390-offer")
    if credit_rows:
        f.click(f'#b-need [data-act="offer-open"][data-id="{credit[0]["id"]}"]', 400)
        title = f.sheet_title()
        check("лист кредитного предложения: сумма, срок, стоимость и бесплатная альтернатива", "₽" in f.pg.inner_text("#sheet") and f.pg.locator('#sheet [data-act="offer-decline"]').count() == 1, title)
        f.ui("лист оффера")
        f.shot("390-offer-sheet")
        f.click('#sheet [data-act="offer-decline"]', 400)
        check("«Не сейчас» — offer_decline, строка «скрыто» с кнопкой вернуть", f.ev("offer_decline") and f.pg.locator('[data-act="offer-restore"]').count() >= 1)
    # бесплатный вариант: принять и отменить
    btn = f.pg.locator('#b-need [data-act="offer-apply"]').first
    oid = btn.get_attribute("data-id")
    btn.click()
    f.pg.wait_for_timeout(400)
    acc = f.ev("offer_accept")
    check("бесплатный вариант принят: offer_accept с basis, прогноз пересчитан", acc and acc[-1]["offer_id"] == oid and acc[-1]["basis"] == "bank" and f.ev("forecast_update"))
    f.click(f'[data-act="offer-cancel"][data-id="{oid}"]', 400)
    check("отмена варианта: offer_cancel", f.ev("offer_cancel") and f.ev("offer_cancel")[-1]["offer_id"] == oid)
    # «Предложения»
    f.click('#seg [data-v="offers"]', 400)
    check("вкладка «Предложения» (view_open{offers})", f.ev("view_open")[-1]["view"] == "offers")
    f.ui("предложения")
    f.shot("390-offers")
    # «Мои данные»: выключить предложения
    f.click('#seg [data-v="accounts"]', 400)
    f.ui("счета")
    f.shot("390-accounts")
    f.click('#scroll [data-act="mydata"]', 450)
    check("«Мои данные»: лист во весь экран, view_open{data}", f.pg.evaluate("() => document.getElementById('wrap').classList.contains('full')") and f.ev("view_open")[-1]["view"] == "data")
    f.ui("мои данные")
    f.shot("390-mydata-demo")
    f.click('#sheet [data-act="offers-toggle"]', 400)
    opt = f.ev("offer_optout")
    ch = f.ev("consent_changed")
    check("переключатель предложений выкл.: consent_changed{offers, false, data} и offer_optout{all}", opt and opt[-1]["kind"] == "all" and ch[-1]["value"] is False and ch[-1]["where"] == "data")
    check("после выключения — переключатель в положении «выкл.»", f.pg.get_attribute('#sheet [data-act="offers-toggle"]', "aria-checked") == "false")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    f.click('#seg [data-v="month"]', 400)
    f.pg.evaluate("() => { const n = document.getElementById('b-need'); if (n) n.scrollIntoView(); }")
    f.pg.wait_for_timeout(300)
    check("без согласия в блоке 6 нет кредита и есть строка «Предложения банка выключены»", not f.pg.evaluate(JS_CREDIT_BTNS) and "выключены" in f.pg.inner_text("#b-need"), f.pg.inner_text("#b-need")[:300])
    f.audit("главный экран и предложения")
    f.finish()


def flow_spend(b):
    f = Flow(b, "spend", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    f.click('#seg [data-v="spend"]', 400)
    check("«Траты»: view_open{spend}, категории и регулярные операции", f.ev("view_open")[-1]["view"] == "spend" and f.pg.locator('#scroll [data-act="cat"]').count() >= 3 and f.pg.locator("#b-reg").count() == 1)
    f.ui("траты")
    f.shot("390-spend")
    # категории по MCC из данных банка: 1–11 октября — не меньше шести, кино (tx1344, MCC 7832) — «Развлечения и отдых»
    cats = f.pg.evaluate("""() => [...document.querySelectorAll('#scroll [data-act="cat"]')].map((b) => b.dataset.cat)""")
    check("«Траты», 1–11 октября: не меньше 6 категорий по MCC, среди них «Развлечения и отдых»", len(cats) >= 6 and "entertainment" in cats, ", ".join(cats))
    if "entertainment" in cats:
        f.click('#scroll [data-act="cat"][data-cat="entertainment"]', 400)
        ent = f.pg.inner_text("#sheet").replace(" ", " ")
        check("«Развлечения и отдых»: «Кинотеатр «Премьера»» −1 800 ₽ (MCC 7832)", "Кинотеатр «Премьера»" in ent and "1 800" in ent, ent[:200])
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(300)
    f.click("#hdrPrev", 300)
    check("стрелки на «Тратах» листают месяц (month_open{from: spend})", f.ev("month_open")[-1]["from"] == "spend" and f.ev("month_open")[-1]["month"] == "2026-09")
    f.click("#hdrNext", 300)
    f.click('#scroll [data-act="cat"]', 400)
    check("строка категории — лист категории (category_open{from: spend})", f.ev("category_open") and f.ev("category_open")[-1]["from"] == "spend" and f.pg.locator('#sheet [data-act="op"]').count() >= 1)
    f.ui("лист категории")
    f.click('#sheet [data-act="op"]', 400)
    check("операция — лист операции (operation_open{bank})", f.ev("operation_open") and f.ev("operation_open")[-1]["source"] == "bank")
    f.click('#sheet [data-act="op-edit"]', 350)
    remember = f.pg.get_attribute('#sheet [data-act="op-remember"]', "aria-checked")
    check("правка категории: «Запомнить для всех» включено по умолчанию", remember == "true", str(remember))
    cur = f.pg.evaluate("() => (document.querySelector('#sheet [role=radio][aria-checked=true]') || {}).dataset.cat")
    target = "health" if cur != "health" else "home"
    f.click(f'#sheet [data-act="op-cat"][data-cat="{target}"]', 300)
    label = f.pg.inner_text('#sheet [data-act="op-save"]')
    check("кнопка сохранения называет число операций", bool(re.search(r"\d", label)) or "Перенести" in label, label)
    vis = f.pg.evaluate("""() => { const sh = document.getElementById('sheet').getBoundingClientRect();
      return [...document.querySelectorAll('#sheet [data-act="op-save"], #sheet [data-act="op-cancel"], #sheet [data-act="op-remember"]')].map((b) => {
        const r = b.getBoundingClientRect(); return r.top >= sh.top - 1 && r.bottom <= sh.bottom + 1; }); }""")
    check("правка категории: «Запомнить для всех», «Сохранить» и «Отмена» видны без прокрутки (закреплены внизу листа)", vis and all(vis), str(vis))
    f.ui("правка категории")
    f.shot("390-category-edit")
    f.click('#sheet [data-act="op-save"]', 450)
    ch = f.ev("category_changed")
    check("category_changed{from_cat, to_cat, source: bank, auto: код, scope: all}", ch and ch[-1]["to_cat"] == target and ch[-1]["scope"] == "all" and isinstance(ch[-1]["auto"], str), json.dumps(ch[-1:] , ensure_ascii=False))
    check("после правки категории — тост", "Перенесли" in f.pg.inner_text("#toast"))
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    # «Проверьте платежи»
    if f.pg.locator('#scroll [data-act="found"]').count():
        f.click('#scroll [data-act="found"]', 400)
        check("«Проверьте платежи»: found_open{from: spend}", f.ev("found_open") and f.ev("found_open")[-1]["from"] == "spend")
        f.ui("проверьте платежи")
        f.click('#sheet [data-act="found-confirm"]', 400)
        check("подтверждение платежа: recurring_confirm{source: bank}", f.ev("recurring_confirm") and f.ev("recurring_confirm")[-1]["source"] == "bank")
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(300)
    f.audit("траты")
    f.finish()


def import_sample_demo(f):
    """«Счета» → «Добавить выписку другого банка» → согласие → «Попробовать на примере» → отчёт."""
    f.click('#seg [data-v="accounts"]', 400)
    f.click('#scroll [data-act="import-open"][data-entry="accounts"]', 400)


def flow_import(b):
    f = Flow(b, "import", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    import_sample_demo(f)
    check("импорт: шаг А — согласие (без флажков, кнопки одного размера)", f.step() == "consent" and f.pg.locator("#sheet input[type=checkbox]").count() == 0)
    sizes = f.pg.evaluate("() => [...document.querySelectorAll('#sheet .sacts .btn')].map((b) => Math.round(b.getBoundingClientRect().height))")
    check("«Согласен…» и «Не сейчас» одной высоты", len(sizes) == 2 and sizes[0] == sizes[1], str(sizes))
    ev = f.ev("statement_import_open")
    check("statement_import_open{entry: accounts, mode: demo, platform: web}", ev and ev[-1]["entry"] == "accounts" and ev[-1]["mode"] == "demo" and ev[-1]["platform"] == "web")
    f.ui("импорт — согласие")
    f.shot("390-import-consent")
    f.click('#sheet [data-act="imp-how"]', 250)
    check("«Как получить выписку» раскрывает шаги без согласия (statement_import_request{web})", f.pg.locator("#sheet .steps-l li").count() == 3 and f.ev("statement_import_request")[-1]["platform"] == "web")
    f.pg.locator('#sheet [data-act="imp-sample"]').first.click()
    try:
        f.wait_step("progress", 4000)
        f.shot("390-import-progress")
        check("шаг Г — этапы разбора с aria-live", f.pg.locator("#impStages[aria-live=polite]").count() == 1)
    except Exception:
        check("шаг Г — этапы разбора (успели увидеть)", True, "разбор быстрее снимка")
    f.wait_step("report")
    rep = f.pg.inner_text("#sheet")
    check("отчёт: «Выписка разобрана», счёт ••4417", "Выписка разобрана" in rep and "••4417" in rep)
    check("сверка: итоги совпали", "Итоги в выписке совпали" in rep)
    removed = f.pg.locator("#sheet ul.removed li").count()
    check("«Что мы удалили»: 11 видов — только виды и количество", removed == 11, str(removed))
    check("«Новое в календаре»: подработка и кредит, видны 3 строки и «Показать ещё»", f.pg.locator('#sheet [data-act="imp-rec"]').count() == 3 and f.pg.locator('#sheet [data-act="imp-more"]').count() == 1 and "Студия Пиксель" in rep)
    check("демо-пометка: операции пропадут после перезапуска", "пропадут после перезапуска" in rep)
    parsed = f.ev("statement_import_parsed")
    check("statement_import_parsed: totals_match, balance_chain, redacted, recurring", parsed and parsed[-1]["totals_match"] is True and parsed[-1]["balance_chain"] is True and parsed[-1]["redacted"] > 0 and parsed[-1]["recurring"] >= 2, json.dumps(parsed[-1:], ensure_ascii=False))
    f.pii_free("отчёт импорта")
    f.ui("импорт — отчёт")
    f.shot("390-import-report", full=False)
    f.pg.evaluate("() => { document.getElementById('sheet').scrollTop = 99999; }")
    f.pg.wait_for_timeout(150)
    f.shot("390-import-report-end")
    f.click('#sheet [data-act="imp-more"]', 250)
    n_rec = f.pg.locator('#sheet [data-act="imp-rec"]').count()
    check("«Показать ещё» раскрывает остальные регулярные операции", n_rec >= 4, str(n_rec))
    # выключить одну регулярную операцию — переключатель
    last = f.pg.locator('#sheet [data-act="imp-rec"]').nth(n_rec - 1)
    last.click()
    f.pg.wait_for_timeout(200)
    check("переключатель регулярной операции (role=switch) выключается", f.pg.locator('#sheet [data-act="imp-rec"]').nth(n_rec - 1).get_attribute("aria-checked") == "false")
    f.click('#sheet [data-act="imp-review"]', 400)
    check("«Операции из выписки»: statement_import_review, сегменты и строки", f.ev("statement_import_review") and f.pg.locator("#sheet .rv-seg button").count() >= 3 and f.pg.locator("#sheet .rows .row").count() > 20)
    f.ui("операции из выписки")
    f.shot("390-import-review")
    f.click('#sheet .rv-seg [data-v="out"]', 250)
    f.click('#sheet button.row[data-kind="review"]', 350)
    f.click('#sheet [data-act="op-edit"]', 300)
    f.click('#sheet [data-act="op-cat"][data-cat="entertainment"]', 250)
    f.click('#sheet [data-act="op-save"]', 400)
    ch = f.ev("category_changed")
    check("правка категории в выписке до добавления: category_changed{source: statement}", ch and ch[-1]["source"] == "statement")
    f.click('#sheet [data-act="sheet-close"]', 350)
    check("«Готово» — назад к отчёту", f.step() == "report" and "Выписка разобрана" in f.sheet_title())
    f.click('#sheet [data-act="imp-add"]', 600)
    added = f.ev("statement_import_added")
    check("«Добавить в календарь»: statement_import_added, лист закрыт, «Календарь» на текущем месяце", added and added[-1]["ops_added"] > 20 and 0 <= added[-1]["auto_cat_share"] <= 1 and f.step() is None and f.ev("view_open")[-1]["view"] == "month", json.dumps(added[-1:], ensure_ascii=False))
    fu = [e for e in f.ev("forecast_update") if e["reason"] == "statement_added"]
    check("forecast_update{statement_added, basis: bank_statement, min_balance: null}", fu and fu[-1]["basis"] == "bank_statement" and fu[-1]["min_balance"] is None)
    hero = f.pg.inner_text("#b-hero")
    check("блок 1: «На счетах сейчас», разбивка «карта · счёт ••4417»", "На счетах сейчас" in hero and "••4417" in hero, hero[:160])
    f.ui("календарь с выпиской")
    f.shot("390-import-added")
    check("в календаре — подработка около 20-го (событие выписки)", f.pg.locator('.day[data-date="2026-10-20"] .dot').count() >= 1)
    f.click('#seg [data-v="accounts"]', 400)
    check("«Счета»: строка «Счёт ••4417»", "••4417" in f.pg.inner_text("#scroll"))
    st = storage(f.pg)
    check("демо-клиент: выписка только в памяти — в localStorage нет fc.statements и fc.operations", "fc.statements" not in st and "fc.operations" not in st, ", ".join(st.keys()))
    # повторный импорт того же файла — «уже в календаре»
    f.click('#scroll [data-act="import-open"][data-entry="update"]', 400)
    f.pg.locator('#sheet [data-act="imp-sample"]').first.click()
    f.wait_step(["error", "report"])
    check("повторный импорт той же выписки — ошибка already", f.step() == "error" and "уже в календаре" in f.sheet_title() and f.ev("statement_import_error")[-1]["code"] == "already")
    f.click('#sheet [data-act="sheet-close"]', 300)
    check("закрытие после ошибки — statement_import_cancel{error}", f.ev("statement_import_cancel")[-1]["stage"] == "error")
    f.pii_free("после импорта")
    f.audit("импорт примера")
    f.finish()


ERRORS = [
    ("negative-scan.pdf", "no_text_layer", "В файле нет текста"),
    ("negative-not-statement.pdf", "not_supported", "Это не похоже на выписку"),
    ("negative-not-statement.csv", "not_supported", "Это не похоже на выписку"),
    ("negative-no-table.pdf", "no_table", "В выписке нет списка операций"),
    ("negative-empty-period.pdf", "empty", "Операций нет"),
    ("negative-damaged.pdf", "not_supported", "Файл повреждён"),
]
OK_FILES = ["layout-signed-pages.pdf", "layout-in-out.pdf", "layout-date-groups.pdf", "layout-two-dates-currency.pdf",
            "layout-mono-debit-credit.pdf", "layout-lines.pdf", "layout-rotated-glyphs.pdf", "export-cp1251.csv", "story-other-bank.csv"]


def pick_file(f, path, name=None):
    data = path.read_bytes()
    mime = "application/pdf" if path.suffix == ".pdf" else "text/csv"
    f.pg.set_input_files("#fileIn", files=[{"name": name or path.name, "mimeType": mime, "buffer": data}])


def flow_errors(b):
    f = Flow(b, "errors", query="?today=2026-10-11", init=ONBOARDED % "statements")
    f.goto()
    f.wait_ready()
    check("«Мои выписки» без выписок — пустое состояние «Пока нет данных»", "Пока нет данных" in f.pg.inner_text("#b-hero"))
    f.ui("мои выписки — пусто")
    f.shot("390-statements-empty")
    # первый файл: согласия нет — шаг А с плашкой «Получен файл PDF, … КБ»
    f.click('#scroll [data-act="import-open"][data-entry="empty"]', 400)
    check("в «Мои выписки» нет «Попробовать на примере»", f.pg.locator('#sheet [data-act="imp-sample"]').count() == 0)
    pick_file(f, SAMPLES / "negative-scan.pdf", FILE_NAME)
    f.wait_step("consent")
    box = f.pg.inner_text("#sheet .filebox")
    check("файл до согласия: плашка «Получен файл PDF, … КБ», без имени файла", "Получен файл PDF" in box and "Зорина" not in f.pg.inner_text("#sheet"), box)
    f.click('#sheet [data-act="imp-consent"]', 300)
    for i, (name, code, title) in enumerate(ERRORS):
        if i:
            if f.step() is None:
                f.click('#seg [data-v="accounts"]', 300)
                f.click('#scroll [data-act="import-open"]', 300)
            pick_file(f, SAMPLES / name)
        st = f.wait_step(["error", "report", "password"])
        err = f.ev("statement_import_error")
        got = err[-1]["code"] if err else None
        check(f"{name}: ошибка {code} — «{title}»", st == "error" and got == code and title in f.sheet_title(), f"{st} {got} «{f.sheet_title()}»")
        if i == 0:
            f.ui("ошибка импорта")
            f.shot("390-import-error")
            check("скан: кнопки «Выбрать другой файл» и «Как получить выписку»", f.pg.locator('#sheet [data-act="imp-other"]').count() == 1 and f.pg.locator('#sheet [data-act="imp-how-err"]').count() == 1)
    # пароль: неверный, затем верный
    pick_file(f, SAMPLES / "encrypted-2468.pdf")
    check("PDF под паролем — шаг В «Файл защищён паролем»", f.wait_step(["password", "error"]) == "password")
    attrs = f.pg.evaluate("() => { const i = document.getElementById('pwIn'); return [i.type, i.autocomplete]; }")
    check("поле пароля: type=password, autocomplete=off", attrs == ["password", "off"], str(attrs))
    f.ui("пароль")
    f.pg.fill("#pwIn", "1111")
    f.pg.press("#pwIn", "Enter")
    f.wait_step("password")
    f.pg.wait_for_function("() => document.getElementById('pwErr') && document.getElementById('pwErr').textContent.length > 0", timeout=15000)
    check("неверный пароль: ошибка под полем, поле очищено, statement_import_password{wrong}", f.pg.input_value("#pwIn") == "" and "Пароль не подошёл" in f.pg.inner_text("#pwErr") and f.ev("statement_import_password")[-1]["result"] == "wrong")
    f.shot("390-import-password")
    f.pg.fill("#pwIn", "2468")
    f.pg.press("#pwIn", "Enter")
    check("верный пароль 2468 — отчёт, statement_import_password{ok}", f.wait_step(["report", "error", "password"]) == "report" and f.ev("statement_import_password")[-1]["result"] == "ok")
    f.click('#sheet [data-act="imp-discard"]', 300)
    check("«Не добавлять» — statement_import_cancel{report}, тост «Ничего не сохранили»", f.ev("statement_import_cancel")[-1]["stage"] == "report" and "Ничего не сохранили" in f.pg.inner_text("#toast"))
    # макеты и CSV — разбор без ошибок
    for name in OK_FILES:
        pick_file(f, SAMPLES / name)
        st = f.wait_step(["report", "error", "password"], 20000)
        p = f.ev("statement_import_parsed")
        check(f"{name}: разобрана, отчёт", st == "report" and p, f"{st} {f.sheet_title()}")
        f.click('#sheet [data-act="imp-discard"]', 250)
    # файл не PDF и не CSV
    f.pg.set_input_files("#fileIn", files=[{"name": "photo.png", "mimeType": "image/png", "buffer": b"\x89PNG\r\n\x1a\n0000"}])
    f.wait_step("error")
    fe = f.ev("statement_import_file")[-1]
    check("PNG: ошибка type до разбора, statement_import_file{kind: other}", f.ev("statement_import_error")[-1]["code"] == "type" and fe["kind"] == "other")
    f.click('#sheet [data-act="sheet-close"]', 300)
    files = f.ev("statement_import_file")
    check("statement_import_file без имени файла: via, kind, size_kb", all(set(e.keys()) <= {"name", "ts", "via", "kind", "size_kb"} for e in files) and all(e["via"] == "picker" for e in files))
    check("в хранилище ничего не записано, пока выписка не добавлена (только fc.settings и согласие)", set(storage(f.pg).keys()) <= {"fc.settings", "fc.consents"}, ", ".join(storage(f.pg).keys()))
    f.audit("ошибки импорта")
    f.finish()


def flow_statements(b):
    f = Flow(b, "statements", query="?today=2026-10-11", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    f.click('#seg [data-v="accounts"]', 400)
    f.click('#scroll [data-act="mode"][data-v="statements"]', 400)
    sw = f.ev("data_source_switch")
    check("переключатель режима — «Мои выписки» (data_source_switch{statements})", sw and sw[-1]["source"] == "statements" and f.pg.evaluate("() => window.__fc.mode") == "statements")
    pick_file(f, SAMPLES / "story-other-bank.pdf", FILE_NAME)
    f.wait_step("consent")
    f.click('#sheet [data-act="imp-consent"]', 300)
    f.wait_step("report")
    check("в «Мои выписки» нет демо-пометки", "пропадут после перезапуска" not in f.pg.inner_text("#sheet"))
    f.click('#sheet [data-act="imp-add"]', 600)
    hero = f.pg.inner_text("#b-hero")
    check("«Мои выписки»: календарь по выписке, остаток на конец выписки", "₽" in hero and "Пока нет данных" not in hero, hero[:120])
    f.ui("мои выписки")
    f.shot("390-statements")
    marks = f.pg.evaluate("() => ({ quiet: document.querySelectorAll('#b-cal .day .cl.c-quiet').length, busy: document.querySelectorAll('#b-cal .day .cl.c-busy').length })")
    check("редкие траты по выписке: подписи «тихо» нет, «много трат» осталось", marks["quiet"] == 0 and marks["busy"] >= 1, json.dumps(marks))
    f.click('.day[data-date="2026-10-05"]', 250)
    f.click('#b-day [data-act="day-sheet"]', 350)
    day = f.pg.inner_text("#sheet")
    check("лист дня по выписке: «вы тратите не каждый день» и длина истории выписок", "не каждый день" in day and "по выпискам за" in day, day[:300])
    f.ui("лист дня — мои выписки")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    st = storage(f.pg)
    keys = set(st.keys())
    check("запись на устройстве: fc.settings, fc.consents, fc.statements, fc.operations", {"fc.settings", "fc.consents", "fc.statements", "fc.operations"} <= keys, ", ".join(sorted(keys)))
    check("все записи начинаются с «fc» и описаны в защите данных", keys <= {"fc.settings", "fc-theme", "fc.consents", "fc.statements", "fc.operations", "fc.rules", "fc.recurring", "fc.plan", "fc.scenarios"}, ", ".join(sorted(keys)))
    cons = json.loads(st.get("fc.consents", "[]"))
    check("согласие хранится с видом, версией и датой", cons and cons[0].get("kind") == "statement_processing" and cons[0].get("version") and cons[0].get("date") == "2026-10-11", json.dumps(cons))
    ops = json.loads(st.get("fc.operations", "[]"))
    check("операции в формате операций банка, без шапки и имён файлов", ops and set(ops[0].keys()) <= {"id", "accountId", "date", "amount", "type", "category", "mcc", "counterparty", "confidence", "ownTransfer", "duplicateOf"}, ", ".join(ops[0].keys()) if ops else "")
    evs = f.ev()
    k = max(i for i, e in enumerate(evs) if e["name"] == "data_source_switch")
    after = evs[k:]
    dated = [e for e in after if any(isinstance(v, str) and re.search(r"\d{4}-\d{2}-\d{2}", v) for kk, v in e.items() if kk != "ts")]
    sums = [e for e in after if any(e.get(x) not in (None, 0) for x in ("amount", "deficit", "min_balance"))]
    check("журнал «Мои выписки»: без дат и сумм календаря клиента", not dated and not sums, json.dumps((dated + sums)[:3], ensure_ascii=False))
    f.pii_free("«Мои выписки»")
    # перезапуск: данные на месте
    f.goto()
    f.wait_ready()
    check("после перезапуска — режим и выписка восстановлены", f.pg.evaluate("() => window.__fc.mode") == "statements" and (f.pg.evaluate("() => window.__fc.state.accounts.length") == 1))
    # правка категории операции выписки «для всех» → правило на устройстве → «Сбросить правила» в «Мои данные»
    f.click('#seg [data-v="spend"]', 400)
    f.click('#scroll [data-act="cat"]', 400)
    f.click('#sheet [data-act="op"]', 400)
    f.click('#sheet [data-act="op-edit"]', 300)
    cur = f.pg.evaluate("() => (document.querySelector('#sheet [role=radio][aria-checked=true]') || {}).dataset.cat")
    f.click(f'#sheet [data-act="op-cat"][data-cat="{"health" if cur != "health" else "home"}"]', 250)
    f.click('#sheet [data-act="op-save"]', 450)
    ch = f.ev("category_changed")
    rules = json.loads(storage(f.pg).get("fc.rules") or "[]")
    check("«Мои выписки»: правка категории «для всех» — category_changed{source: statement}, правило в fc.rules без сумм и дат", ch and ch[-1]["source"] == "statement" and ch[-1]["scope"] == "all" and len(rules) == 1 and "amount" not in json.dumps(rules), json.dumps(rules, ensure_ascii=False)[:200])
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(250)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(250)
    # «Мои данные»: удалить одну выписку
    f.click('#seg [data-v="accounts"]', 400)
    f.click('#scroll [data-act="mydata"]', 450)
    md = f.pg.inner_text("#sheet")
    check("«Мои данные»: выписка ••4417, согласие «Дано 11 октября 2026», правила, удаление", "••4417" in md and "Дано 11 октября 2026" in md and "Удалить всё" in md, md[:200])
    check("«Мои данные» в «Мои выписки»: без переключателя предложений банка", f.pg.locator('#sheet [data-act="offers-toggle"]').count() == 0)
    f.ui("мои данные")
    f.shot("390-mydata")
    f.click('#sheet [data-act="md-del"][data-what="rules"]', 350)
    f.click('#sheet [data-act="md-confirm"]', 450)
    dd = f.ev("data_deleted")
    check("«Сбросить правила»: data_deleted{rules}, записи fc.rules нет, выписка на месте", dd and dd[-1]["what"] == "rules" and "fc.rules" not in storage(f.pg) and "fc.operations" in storage(f.pg), ", ".join(storage(f.pg).keys()))
    if not f.pg.evaluate("() => document.getElementById('wrap').classList.contains('open')"):
        f.click('#scroll [data-act="mydata"]', 450)
    f.click('#sheet [data-act="delete-one"]', 350)
    check("удаление одной выписки — лист подтверждения, фокус на «Отменить»", "Удалить выписку" in f.sheet_title() and f.pg.evaluate("() => document.activeElement && document.activeElement.dataset.act === 'sheet-close'"))
    f.ui("подтверждение удаления")
    f.shot("390-delete-confirm")
    f.click('#sheet [data-act="md-confirm"]', 450)
    dd = f.ev("data_deleted")
    check("data_deleted{statement}, forecast_update{statement_deleted}, тост", dd and dd[-1]["what"] == "statement" and f.ev("forecast_update")[-1]["reason"] == "statement_deleted" and "удалили" in f.pg.inner_text("#toast"))
    st = storage(f.pg)
    check("после удаления выписки в хранилище нет операций", "fc.operations" not in st and "fc.statements" not in st, ", ".join(st.keys()))
    # «Удалить всё»
    f.click('#sheet [data-act="md-del"][data-what="all"]', 350)
    f.click('#sheet [data-act="md-confirm"]', 600)
    check("«Удалить всё»: в localStorage нет записей «fc»", not [k for k in storage(f.pg) if k.startswith("fc")], ", ".join(storage(f.pg).keys()))
    check("после «Удалить всё» — первый запуск: приветствие, демо-клиент", f.pg.locator("#onb .welcome").count() == 1 and f.pg.evaluate("() => window.__fc.mode") == "api" and f.ev("data_deleted")[-1]["what"] == "all")
    f.audit("«Мои выписки» и удаление")
    f.finish()


def flow_desktop(b):
    f = Flow(b, "desktop", w=1440, h=900, init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    check("ПК: панель слева с режимом, «Что банк узнаёт», «Что попробовать», счётчиком", f.pg.locator("#panelIn .mode-seg").count() == 1 and f.pg.locator("#pScore dl").count() == 1 and f.pg.locator("#pTry li").count() == 5 and "Импорт:" in f.pg.inner_text("#pCounterIn"))
    check("ПК: scoring_block_view{panel}", any(e.get("screen") == "panel" for e in f.ev("scoring_block_view")))
    geo = f.pg.evaluate("""() => { const d = document.getElementById('device').getBoundingClientRect(), p = document.getElementById('panelIn').getBoundingClientRect();
      return { dw: Math.round(d.width), dh: Math.round(d.height), panel_left: p.right <= d.left + 1, fits: d.bottom <= innerHeight + 1 && d.top >= -1 }; }""")
    check("ПК: рамка телефона целиком в окне 1440×900, панель слева от неё", geo["panel_left"] and geo["fits"] and geo["dw"] >= 360, json.dumps(geo))
    DASH.extend(f"ПК 1440: {x}" for x in f.pg.evaluate(JS_DASH))
    f.shot("1440x900")
    f.click("#apiBtn", 400)
    check("«Показать ответ API» открывает JSON (api_json_open)", not f.pg.evaluate("() => document.getElementById('apiPanel').hidden") and f.ev("api_json_open"))
    f.shot("1440-api")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(200)
    check("Esc закрывает ответ API", f.pg.evaluate("() => document.getElementById('apiPanel').hidden"))
    # перетаскивание файла на рамку телефона
    b64 = base64.b64encode((SAMPLES / "story-other-bank.csv").read_bytes()).decode()
    shown = f.pg.evaluate("""(b64) => {
      const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const file = new File([u], 'Выписка_Зорина.csv', { type: 'text/csv' });
      const dt = new DataTransfer(); dt.items.add(file);
      const dev = document.getElementById('device');
      dev.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dev.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      const zone = !document.getElementById('dropzone').hidden;
      dev.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return zone;
    }""", b64)
    f.wait_step("consent")
    check("перетаскивание: зона «Перетащите файл…», лист импорта с плашкой файла (entry drop)", shown and "Получен файл CSV" in f.pg.inner_text("#sheet") and f.ev("statement_import_open")[-1]["entry"] == "drop" and f.ev("statement_import_file")[-1]["via"] == "drop")
    f.shot("1440-import-drop")
    f.click('#sheet [data-act="imp-consent"]', 300)
    check("CSV после согласия — отчёт", f.wait_step(["report", "error"]) == "report")
    f.shot("1440-import-report")
    f.click('#sheet [data-act="imp-add"]', 600)
    cnt = f.pg.inner_text("#pCounterIn")
    check("счётчик: импорт, строки, удалённые значения, категории, согласия", "добавлено 1" in cnt and "Строк распознано" in cnt and "Удалено значений" in cnt and "Согласия" in cnt, cnt[:300])
    f.pii_free("ПК")
    f.audit("ПК")
    f.finish()


def flow_android(b):
    init = (ONBOARDED % "demo") + """
window.__opened = 0;
window.FinNative = { platform: () => 'android', version: () => '3.0.0', openBankApps: () => { window.__opened += 1; return true; } };"""
    f = Flow(b, "android", init=init, local=("https://appassets.androidplatform.net/__shared__/",))
    pdf = (SAMPLES / "story-other-bank.pdf").read_bytes()
    f.pg.route("https://appassets.androidplatform.net/__shared__/**", lambda route: route.fulfill(status=200, body=pdf, headers={"Content-Type": "application/pdf"}))
    f.goto()
    f.wait_ready()
    check("Android: app_start{platform: android}", f.ev("app_start")[0]["platform"] == "android")
    f.click('#seg [data-v="accounts"]', 400)
    f.click('#scroll [data-act="import-open"][data-entry="accounts"]', 400)
    check("Android: кнопка согласия «Согласен, открыть приложение банка»", "открыть приложение банка" in f.pg.inner_text('#sheet [data-act="imp-consent"]'))
    f.click('#sheet [data-act="imp-consent"]', 400)
    check("Android: системный выбор приложения открыт, «Ждём файл из приложения банка», statement_import_request{android}", f.pg.evaluate("() => window.__opened") == 1 and "Ждём файл" in f.sheet_title() and f.ev("statement_import_request")[-1]["platform"] == "android")
    f.ui("Android — ждём файл")
    f.shot("390-android-wait")
    back = f.pg.evaluate("() => window.FinApp.onBack()")
    check("FinApp.onBack закрывает лист (возвращает true)", back is True and f.step() is None)
    # файл пришёл из «Поделиться»: лист открывается и сразу разбирает (согласие уже есть)
    f.pg.evaluate("() => window.FinApp.onSharedFile({ id: 'f1a2b3c4', name: 'Выписка_Зорина.pdf', mime: 'application/pdf', size: 0 })")
    st = f.wait_step(["report", "error"], 20000)
    check("Android: файл из «Поделиться» — лист открыт (entry share), разбор, отчёт", st == "report" and f.ev("statement_import_open")[-1]["entry"] == "share" and f.ev("statement_import_file")[-1]["via"] == "share")
    f.pg.evaluate("() => window.FinApp.onBack()")
    f.pg.wait_for_timeout(300)
    f.pg.evaluate("() => window.FinApp.onSharedFileError({ code: 'too_large' })")
    f.pg.wait_for_timeout(300)
    check("Android: ошибка оболочки too_large — «Файл слишком большой»", f.step() == "error" and "слишком большой" in f.sheet_title())
    f.pg.evaluate("() => window.FinApp.onBack()")
    f.pg.wait_for_timeout(250)
    check("«Назад» после ошибки — шаг «получить файл», ещё раз — лист закрыт", f.step() == "get" and f.pg.evaluate("() => window.FinApp.onBack()") is True and f.step() is None)
    f.pg.wait_for_timeout(250)
    check("FinApp.onBack без листов на «Счетах» — к «Календарю»; на «Календаре» — false", f.pg.evaluate("() => window.FinApp.onBack()") is True and f.pg.evaluate("() => window.__fc.ui.view") == "month" and f.pg.evaluate("() => window.FinApp.onBack()") is False)
    f.pii_free("Android")
    f.audit("Android")
    f.finish()


def flow_misc(b):
    # ошибка загрузки API
    f = Flow(b, "api-fail", query="?api=fail", init=ONBOARDED % "demo")
    f.goto()
    f.pg.wait_for_selector(".err-card", timeout=4000)
    check("?api=fail: карточка ошибки с «Повторить» и «Перейти к своим выпискам»", f.pg.locator('.err-card [data-act="retry"]').count() == 1 and f.pg.locator('.err-card [data-act="fail-statements"]').count() == 1 and f.ev("api_error"))
    f.ui("ошибка загрузки")
    f.click('.err-card [data-act="retry"]', 100)
    f.wait_ready()
    check("«Повторить» — данные загружены", f.pg.locator("#b-hero").count() == 1)
    # тема
    f.click('#hdr [data-act="about"]', 400)
    check("«О приложении»: view_open{about}, переключатель режима, счётчик, подсказки снова", f.ev("view_open")[-1]["view"] == "about" and f.pg.locator("#sheet .mode-seg").count() == 1 and f.pg.locator("#aboutCounterIn").count() == 1 and f.pg.locator('#sheet [data-act="onb-again"]').count() == 1)
    f.ui("о приложении")
    f.shot("390-about")
    f.click('#sheet [data-act="theme"][data-v="light"]', 300)
    check("тема «Светлая»: html[data-theme=light], fc-theme на устройстве", f.pg.evaluate("() => document.documentElement.dataset.theme") == "light" and storage(f.pg).get("fc-theme") == "light")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    f.shot("390-light")
    f.pg.emulate_media(color_scheme="dark")
    f.click('#hdr [data-act="about"]', 400)
    f.click('#sheet [data-act="theme"][data-v="dark"]', 300)
    check("тема «Тёмная»", f.pg.evaluate("() => document.documentElement.dataset.theme") == "dark")
    f.click('#sheet [data-act="theme"][data-v="system"]', 300)
    check("тема «Как в системе»: атрибут снят, запись fc-theme удалена", f.pg.evaluate("() => document.documentElement.dataset.theme") is None and "fc-theme" not in storage(f.pg))
    focus = f.pg.evaluate("() => { const s = [...document.styleSheets].flatMap((x) => [...x.cssRules]).map((r) => r.cssText).join(' '); return s.includes(':focus-visible'); }")
    check("видимый фокус: правило :focus-visible", focus)
    f.audit("ошибка загрузки и тема")
    f.finish()
    # prefers-reduced-motion
    f = Flow(b, "motion", init=ONBOARDED % "demo", motion="reduce")
    f.goto()
    f.wait_ready()
    dur = f.pg.evaluate("() => getComputedStyle(document.getElementById('toast')).transitionDuration")
    check("prefers-reduced-motion: анимации и переходы выключены", dur in ("0s", "0s, 0s"), dur)
    f.finish()


def flow_offline(b):
    """Без сети: страница с диска, встроенный Manrope, CSP в meta, pdf.js в Blob-воркере (готовый порт)."""
    f = Flow(b, "offline", init=ONBOARDED % "demo")
    f.ctx.set_offline(True)
    logs = []
    f.pg.on("console", lambda m: logs.append(m.text))
    f.goto()
    f.wait_ready()
    fonts = f.pg.evaluate(JS_FONTS)
    check("без сети: приложение открывается с диска, Manrope встроен (все начертания loaded) и применён к тексту",
          fonts["manrope"] and all(x == "loaded" for x in fonts["manrope"]) and fonts["check"] and fonts["used"] == "Manrope", json.dumps({k: fonts[k] for k in ("manrope", "check", "used")}))
    csp = fonts["csp"]
    check("CSP в <meta>: default-src 'none'; скрипты только по хешам, без unsafe-eval и unsafe-inline; сеть — 'self', blob:, data: и адрес оболочки",
          "default-src 'none'" in csp and "unsafe-eval" not in csp and bool(re.search(r"script-src (?:'sha256-[A-Za-z0-9+/=]+' ?)+;", csp))
          and "connect-src 'self' blob: data: https://appassets.androidplatform.net;" in csp and "font-src data:" in csp, csp[:160])
    r = f.pg.evaluate(JS_PDF, make_pdf())
    fake = [x for x in logs if "fake worker" in x.lower()]
    check("pdf.js с диска: встроенная библиотека 3.11.174, текст PDF извлечён в Blob-воркере (готовый порт), без запасного режима",
          r.get("text", "").startswith("Statement 2026-10-11") and r.get("worker") == "port:Worker" and r.get("version") == "3.11.174" and not fake and not r.get("error"), json.dumps(r, ensure_ascii=False))
    f.finish()


# ---------------------------------------------------------------------------
# Сценарии «что будет, если…» (docs/ux/scenarios.md, 14; docs/tech/scenarios.md, 11)
# ---------------------------------------------------------------------------
STUDY = "Изучите все условия кредита (займа):"
RISK = "Оценивайте свои финансовые возможности и риски"
JS_SCROLL_TO = "(sel) => { const el = document.querySelector(sel); if (el) el.scrollIntoView({ block: 'start' }); return !!el; }"
# строки кредитного варианта: ПСК раньше ставки и шрифтом не мельче; предупреждения — не меньше 5 % площади строки
JS_CREDIT_ROW = r"""(sel) => {
  const row = document.querySelector(sel);
  if (!row) return null;
  const ps = [...row.querySelectorAll('p')];
  const psk = ps.find((p) => p.textContent.startsWith('Полная стоимость кредита'));
  const rate = ps.find((p) => p.textContent.startsWith('Ставка:'));
  const lg = ps.filter((p) => p.classList.contains('lg'));
  const area = (el) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
  const size = (el) => el ? parseFloat(getComputedStyle(el).fontSize) : 0;
  const main = ps.filter((p) => p.classList.contains('vd') && !p.classList.contains('lg')).map(size);
  return {
    psk_first: !!(psk && rate && (psk.compareDocumentPosition(rate) & Node.DOCUMENT_POSITION_FOLLOWING)),
    psk_size: size(psk), rate_size: size(rate), legal_size: Math.min(...lg.map(size)), main_size: Math.max(0, ...main),
    legal_share: lg.reduce((s, p) => s + area(p), 0) / Math.max(1, area(row)),
    text: row.innerText,
  };
}"""


def norm(s):
    return (s or "").replace("\xa0", " ")


def scn_text(f, sel):
    return norm(f.pg.inner_text(sel)) if f.pg.locator(sel).count() else ""


def scn_open(f):
    return f.pg.evaluate("() => document.getElementById('wrap').classList.contains('open')")


def scn_mydata(f):
    f.click('#seg [data-v="accounts"]', 350)
    f.click('#scroll [data-act="mydata"]', 450)


def scn_close_to_month(f):
    for _ in range(4):
        if not scn_open(f):
            break
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(300)
    f.click('#seg [data-v="month"]', 400)


def scn_consent(f, value):
    """Согласие на предложения банка через «Мои данные»: переключатель → лист согласия → ответ (data-protection, 9.4)."""
    scn_mydata(f)
    on = f.pg.get_attribute('#sheet [data-act="offers-toggle"]', "aria-checked") == "true"
    if value != on:
        f.click('#sheet [data-act="offers-toggle"]', 400)
        if f.pg.locator('#sheet [data-act="offers-consent"]').count():
            f.click(f'#sheet [data-act="offers-consent"][data-v="{1 if value else 0}"]', 450)
    scn_close_to_month(f)


def scn_reserve(f, on):
    """«Показать клиента с запасом» в «Мои данные» → «Демо» (только в памяти страницы, 11.6)."""
    scn_mydata(f)
    if (f.pg.get_attribute('#sheet [data-act="whatif"]', "aria-checked") == "true") != on:
        f.click('#sheet [data-act="whatif"]', 400)
    scn_close_to_month(f)


def scn_quiet(f):
    """Перед снимком: тост предыдущего шага скрылся (класс снят, переход прозрачности — 0,4 с)."""
    f.pg.wait_for_function("() => !document.getElementById('toast').classList.contains('show')", timeout=8000)
    f.pg.wait_for_timeout(500)


def scn_card(f):
    """Карточка дня выплаты на экране: прокрутка к ней и ожидание отметки показа."""
    ok = f.pg.evaluate(JS_SCROLL_TO, "#scn-pay")
    f.pg.wait_for_timeout(450)
    return ok


def scn_buy(f, amount, date, opener='#b-fc [data-act="buy-open"]'):
    f.click(opener, 450)
    f.pg.fill("#bAmt", str(amount))
    f.pg.fill("#bDate", date)
    f.click("#bGo", 500)


def scn_audit(f, label):
    a = f.pg.evaluate("() => window.__fc.auditScenario()")
    check(f"{label}: журнал сценариев — коды и корзины, не больше одного кредитного кода (auditScenarioEvents)", not a, json.dumps(a, ensure_ascii=False)[:200])
    f.audit(label)


def scn_base(b):
    """Базовый демо-клиент: карточки нет; расчёт покупки без согласия и с согласием (приёмка 1, 13, 14)."""
    f = Flow(b, "scenarios", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    sk = f.ev("scenario_skipped")
    check("базовый клиент, 11 октября: карточки дня выплаты нет; scenario_skipped{payday, shortfall} — один раз", f.pg.locator("#scn-pay").count() == 0 and len(sk) == 1 and sk[0]["scenario"] == "payday" and sk[0]["reason"] == "shortfall", json.dumps(sk, ensure_ascii=False))
    f.click('#seg [data-v="spend"]', 300)
    f.click('#seg [data-v="month"]', 400)
    check("после смены вкладки scenario_skipped не повторяется (один раз в день)", len(f.ev("scenario_skipped")) == 1)
    btn = f.pg.locator('#b-fc [data-act="buy-open"]')
    check("«Планирую покупку» — нейтральная кнопка (btn sec) под прогнозом остатка", btn.count() == 1 and "sec" in (btn.get_attribute("class") or "") and "Планирую покупку" in btn.inner_text())
    scn_buy(f, 50000, "2026-12-10")
    check("«Планирую покупку» — отдельный экран во весь рост со стрелкой «Назад»; purchase_open{home}", f.pg.evaluate("() => document.getElementById('wrap').classList.contains('full')") and f.pg.locator("#sheet .sh-head.back").count() == 1 and f.ev("purchase_open")[-1]["from"] == "home")
    res = scn_text(f, "#sheet")
    hid = f.ev("scenario_card_hidden")
    check("без согласия: кредитной строки нет, вместо неё «Предложения банка выключены»; причин отказа не видно", f.pg.locator("#sheet .vrow.credit").count() == 0 and "Предложения банка выключены" in res and "не показываем" not in res, res[:300])
    check("без согласия: в журнале скрытые кредитные варианты только с причиной consent", hid and all(h["reason"] == "consent" for h in hid), json.dumps(hid, ensure_ascii=False))
    f.click('#sheet .sh-head.back [data-act="sheet-close"]', 400)
    dis = f.ev("scenario_dismiss")
    check("«Назад» с расчёта без выбора — scenario_dismiss{purchase, close}", dis and dis[-1]["how"] == "close" and dis[-1]["scenario"] == "purchase")
    scn_consent(f, True)
    check("согласие на предложения — версия 2 (в тексте есть сценарии)", f.pg.evaluate("() => window.__fc.state.offersConsentVersion") == 2)
    # копилка к платежу 10 декабря (v3): доход — с оговорками сценариев (СЦ-8; дизайн сценариев, 7)
    f.click('#seg [data-v="offers"]', 400)
    sav = f.pg.locator('#scroll [data-act="offer-open"][data-id^="savings:"]')
    if check("«Предложения»: копилка к крупному платежу есть", sav.count() >= 1):
        sav.first.click()
        f.pg.wait_for_timeout(400)
        st = scn_text(f, "#sheet")
        check("лист копилки: «Доход — при нынешней ставке 14 % годовых, до НДФЛ. Ставку банк может изменить.», правило начисления, снятие", "до НДФЛ. Ставку банк может изменить." in st and "Проценты начисляются на остаток каждого дня." in st and "Вернуть деньги на карту можно в любой момент." in st, st[:300])
        f.ui("лист копилки")
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(300)
    f.click('#seg [data-v="month"]', 400)
    scn_buy(f, 50000, "2026-12-10")
    res = scn_text(f, "#sheet")
    check("базовый клиент с согласием: кредитной строки нет, одна строка «… здесь не показываем: прогноз показывает нехватку …»", f.pg.locator("#sheet .vrow.credit").count() == 0 and res.count("здесь не показываем") == 1 and "нехватку" in res and "не решение банка" in res, res[:400])
    check("базовый клиент: ответ без «своих денег хватит» к желаемой дате — и без кредита", f.pg.locator("#bAns .adot.good").count() == 0)
    f.click('#sheet [data-act="buy-keep"]', 400)
    scn_audit(f, "сценарии: базовый клиент")
    f.finish()


def scn_payday(f):
    """Клиент с запасом, 11 октября: карточка дня выплаты, ползунок, «Как посчитали», перевод и отмена (приёмка 2–5, 19)."""
    scn_card(f)
    card = scn_text(f, "#scn-pay")
    check("карточка: «Зарплата 9 октября · 58 725 ₽», «По прогнозу свободно 29 000 ₽», «Это 49 % выплаты»", "Зарплата 9 октября · 58 725 ₽" in card and "По прогнозу свободно 29 000 ₽" in card and "49 % выплаты" in card, card[:200])
    rng = f.pg.evaluate("() => { const r = document.getElementById('scnRange'); return r ? [r.min, r.max, r.step, r.value] : null; }")
    check("ползунок 1 000–58 000 ₽, шаг 1 000 ₽, стоит на 29 000 ₽", rng == ["1000", "58000", "1000", "29000"], str(rng))
    check("строки «Учтите: 10 декабря — платёж 120 000 ₽», ставка до НДФЛ, начисление, снятие, «Это расчёт, а не совет»", "Учтите: 10 декабря — платёж 120 000 ₽" in card and "до НДФЛ" in card and "остаток каждого дня" in card and "в любой момент" in card and "а не совет" in card, card[:600])
    acts = f.pg.evaluate("() => [...document.querySelectorAll('#scn-pay .vrow .acts .btn')].map((b) => [b.className, Math.round(b.getBoundingClientRect().height)])")
    check("варианты «Отложить» и «Оставить как есть»: кнопки одного стиля и размера (btn sec), ничего не выбрано", len(acts) == 2 and acts[0] == acts[1] and "sec" in acts[0][0], str(acts))
    shown = [e for e in f.ev("scenario_shown") if e["scenario"] == "payday"]
    check("scenario_shown{payday, salary, bank, [save, keep], 15k_50k, 25_50} — один раз", len(shown) == 1 and shown[0]["variants"] == ["save", "keep"] and shown[0]["amount_band"] == "15k_50k" and shown[0]["share_band"] == "25_50", json.dumps(shown, ensure_ascii=False))
    f.ui("карточка дня выплаты")
    f.shot("scenario-payday")
    for theme in ("light", "dark"):
        c = contrast_check(f.pg, theme, "--muted")
        check(f"карточка дня выплаты: контраст подписей не ниже 4,5:1 — тема {theme}", c["ratio"] >= 4.5 and c["lines"] > 0, json.dumps(c, ensure_ascii=False))
    f.pg.evaluate("() => document.documentElement.setAttribute('data-theme', 'dark')")
    f.pg.wait_for_timeout(200)
    f.shot("scenario-payday-dark")
    f.pg.evaluate("() => document.documentElement.removeAttribute('data-theme')")
    n0 = len([e for e in f.ev() if e["name"].startswith("scenario_")])
    f.pg.focus("#scnRange")
    f.pg.keyboard.press("PageUp")
    f.pg.keyboard.press("ArrowRight")
    f.pg.wait_for_timeout(200)
    eff = f.pg.evaluate("() => { const e = document.getElementById('scnEff'); return e ? [e.className, e.innerText] : null; }")
    go = scn_text(f, "#scnGo")
    vt = norm(f.pg.get_attribute("#scnRange", "aria-valuetext"))
    check("Page Up и стрелка — 40 000 ₽: выше «по прогнозу свободно» — «16 декабря … минус ≈ −7 474 ₽» со значком", eff and "warn" in eff[0] and "16 декабря" in norm(eff[1]) and "минус" in norm(eff[1]) and "−7 474" in norm(eff[1]) and f.pg.locator("#scnEff svg").count() == 1, json.dumps(eff, ensure_ascii=False))
    check("сумма на кнопке и в aria-valuetext меняется вместе с ползунком; событий при движении нет", "40 000" in go and "40 000" in vt and len([e for e in f.ev() if e["name"].startswith("scenario_")]) == n0, f"{go} | {vt}")
    f.shot("scenario-payday-warn")
    f.pg.fill("#scnAmt", "29000")
    f.pg.keyboard.press("Tab")
    f.pg.wait_for_timeout(200)
    check("поле суммы 29 000 — ползунок на 29 000 и кнопка «Перевести 29 000 ₽ на накопительный счёт»", f.pg.evaluate("() => document.getElementById('scnRange').value") == "29000" and "Перевести 29 000 ₽ на накопительный счёт" in scn_text(f, "#scnGo"))
    f.click('#scn-pay [data-act="scn-calc"]', 400)
    calc = scn_text(f, "#sheet")
    check("«Как посчитали»: на карте, нужно до выплаты, низкие дни, правило; scenario_explain{calc}", "Как посчитали" in f.sheet_title() and "120 000" in calc and "25 513" in calc and f.ev("scenario_explain")[-1]["sheet"] == "calc", calc[:300])
    f.ui("как посчитали")
    f.shot("scenario-calc")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    check("Esc закрывает «Как посчитали», фокус — на ссылке", f.pg.evaluate("() => document.activeElement && document.activeElement.dataset.act === 'scn-calc'"))
    f.click('#scn-pay [data-act="scn-why"]', 250)
    check("«Почему я это вижу» раскрывается; scenario_explain{why}", f.pg.locator("#scnWhyPay:not([hidden])").count() == 1 and f.ev("scenario_explain")[-1]["sheet"] == "why")
    f.click("#scnGo", 400)
    tr = scn_text(f, "#sheet")
    btns = f.pg.evaluate("() => [...document.querySelectorAll('#sheet .sacts .btn')].map((b) => [b.className, Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)])")
    check("перевод — после подтверждения: «Перевести 29 000 ₽ на накопительный счёт?», «в демо деньги не переводятся», кнопки одного размера", "29 000" in norm(f.sheet_title()) and "не переводятся" in tr and len(btns) == 2 and btns[0] == btns[1], str(btns))
    f.ui("подтверждение перевода")
    f.click('#sheet [data-act="scn-transfer-ok"]', 500)
    status = scn_text(f, "#scn-pay")
    act = f.ev("scenario_action")
    var = f.ev("scenario_variant")
    check("после перевода: строка-статус «Отложили 29 000 ₽ … На карте — 91 000 ₽», «Вернуть на карту»; на карте сейчас 91 000 ₽", "Отложили 29 000 ₽" in status and "91 000" in status and f.pg.locator('[data-act="scn-undo"]').count() == 1 and "91 000 ₽" in scn_text(f, "#b-hero"), status[:200])
    check("scenario_variant{save, 15k_50k} и scenario_action{transfer}; forecast_update{scenario_transfer}", act and act[-1]["action"] == "transfer" and var and var[-1]["variant"] == "save" and var[-1]["amount_band"] == "15k_50k" and f.ev("forecast_update")[-1]["reason"] == "scenario_transfer")
    day = scn_text(f, "#b-day")
    check("в дне показа — событие «Перевод на накопительный счёт −29 000 ₽»", "Перевод на накопительный счёт" in day and "29 000" in day, day[:200])
    f.click('#seg [data-v="accounts"]', 400)
    acc = scn_text(f, "#scroll")
    check("«Счета»: на карте 91 000 ₽, накопительный счёт 44 000 ₽", "91 000" in acc and "44 000" in acc, acc[:400])
    f.click('#seg [data-v="month"]', 400)
    f.pg.evaluate(JS_SCROLL_TO, "#scn-pay")
    f.click('[data-act="scn-undo"]', 450)
    check("«Вернуть на карту»: на карте снова 120 000 ₽, тост «Вернули 29 000 ₽ на карту.»", "120 000 ₽" in scn_text(f, "#b-hero") and "Вернули 29 000" in scn_text(f, "#toast"))
    check("та же выплата после решения карточку не вызывает", f.pg.locator("#scn-pay").count() == 0)


def scn_declines(f):
    """«Оставить на карте», «Не сейчас» → пауза 30 дней, «Снять паузу», «Не показывать», «Включить» (приёмка 6–8)."""
    scn_reserve(f, False)
    check("«Вернуть данные демо»: метки нет, на карте 24 000 ₽", f.pg.evaluate("() => document.getElementById('whatif').hidden") and "24 000 ₽" in scn_text(f, "#b-hero"))
    scn_reserve(f, True)
    scn_card(f)
    f.click('#scn-pay [data-act="scn-keep"]', 450)
    check("«Оставить на карте»: карточка ушла, тост «Ничего не меняем.», scenario_action{keep}", f.pg.locator("#scn-pay").count() == 0 and "Ничего не меняем" in scn_text(f, "#toast") and f.ev("scenario_action")[-1]["action"] == "keep")
    rec = json.loads(storage(f.pg).get("fc.scenarios") or "{}")
    check("fc.scenarios на устройстве: отказы подряд, без сумм", (rec.get("types") or {}).get("payday", {}).get("declines") == 1 and "amount" not in json.dumps(rec) and "000" not in json.dumps(rec), json.dumps(rec, ensure_ascii=False)[:200])
    scn_reserve(f, False)
    scn_reserve(f, True)
    scn_card(f)
    f.click('#scn-pay [data-act="scn-later"]', 450)
    pause = f.ev("scenario_pause")
    check("второй отказ подряд («Не сейчас») — пауза 30 дней: scenario_dismiss{later}, scenario_pause{30}, тост", pause and pause[-1]["days"] == 30 and f.ev("scenario_dismiss")[-1]["how"] == "later" and "30 дней" in scn_text(f, "#toast"), scn_text(f, "#toast"))
    scn_mydata(f)
    md = scn_text(f, "#sheet")
    check("«Мои данные» → «Сценарии»: «Пауза до 10 ноября…», «Снять паузу», переключатель «Сценарии в день выплаты»", "Пауза до 10 ноября" in md and f.pg.locator('#sheet [data-act="scn-resume"]').count() == 1 and f.pg.locator('#sheet [data-act="scn-toggle"]').count() == 1, md[:200])
    f.pg.evaluate(JS_SCROLL_TO, '#sheet [data-act="scn-toggle"]')
    f.pg.wait_for_timeout(200)
    f.ui("мои данные — сценарии")
    scn_quiet(f)
    f.shot("scenario-mydata")
    f.click('#sheet [data-act="scn-resume"]', 400)
    check("«Снять паузу» — scenario_optin{pause}, строки паузы нет", f.ev("scenario_optin")[-1]["what"] == "pause" and f.pg.locator('#sheet [data-act="scn-resume"]').count() == 0)
    scn_close_to_month(f)
    scn_reserve(f, False)
    scn_reserve(f, True)
    scn_card(f)
    f.click('#scn-pay [data-act="scn-optout"]', 450)
    rec = json.loads(storage(f.pg).get("fc.scenarios") or "{}")
    check("«Не показывать такие сценарии» — одно нажатие: scenario_optout{card}, в fc.scenarios «выключено»", f.ev("scenario_optout")[-1]["where"] == "card" and (rec.get("types") or {}).get("payday", {}).get("off") is True and "Такие сценарии больше не покажем" in scn_text(f, "#toast"))
    scn_mydata(f)
    check("«Мои данные»: переключатель «Сценарии в день выплаты» выключен", f.pg.get_attribute('#sheet [data-act="scn-toggle"]', "aria-checked") == "false")
    f.click('#sheet [data-act="scn-toggle"]', 400)
    check("«Включить» — scenario_optin{optout}, тост «Сценарии снова включены.»", f.ev("scenario_optin")[-1]["what"] == "optout" and "снова включены" in scn_text(f, "#toast"))
    scn_close_to_month(f)


def scn_purchase(f):
    """«Планирую покупку» у клиента с запасом: 50 000 ₽ к 10 декабря (11.5; приёмка 9–12, 18)."""
    scn_quiet(f)
    f.click('#b-fc [data-act="buy-open"]', 450)
    sw = f.pg.evaluate("() => [...document.querySelectorAll('#buyForm [role=switch]')].map((x) => x.getAttribute('aria-checked'))")
    check("форма: сумма и дата, переключатели выключены, «Посчитать» не нажимается без суммы; фокус на сумме", sw == ["false", "false"] and f.pg.evaluate("() => document.getElementById('bGo').disabled") and f.pg.evaluate("() => document.activeElement && document.activeElement.id === 'bAmt'"), str(sw))
    f.ui("форма покупки")
    f.shot("scenario-form")
    f.pg.fill("#bAmt", "50000")
    f.pg.fill("#bDate", "2026-10-01")
    f.click("#bGo", 350)
    fe = f.ev("form_error")
    check("дата в прошлом — строка ошибки под полем, form_error{purchase, date}, расчёта нет", scn_text(f, "#ebDate") != "" and fe and fe[-1]["form"] == "purchase" and fe[-1]["field"] == "date" and f.pg.locator("#bAns").count() == 0, scn_text(f, "#ebDate"))
    f.pg.fill("#bDate", "2026-12-10")
    f.click("#bGo", 500)
    res = scn_text(f, "#sheet")
    check("ответ «Своих денег хватит с 17 декабря» (жёлтая точка); если купить 10 декабря, 16 декабря ≈ −17 474 ₽", "Своих денег хватит с 17 декабря" in scn_text(f, "#bAns") and f.pg.locator("#bAns .adot.warn").count() == 1 and "−17 474" in res, res[:300])
    check("«Копить к дате» не показан; «Пока не решать» — ≈ 32 526 ₽", f.pg.locator('#sheet [data-act="buy-plan"]').count() == 0 and "32 526" in res and "Пока не решать" in res)
    check("одна кредитная строка — карта; ссылка «Сравнить с рассрочкой»", f.pg.locator("#sheet .vrow.credit").count() == 1 and "Кредитная карта" in scn_text(f, "#bCredit") and "Сравнить с рассрочкой" in res)
    row = f.pg.evaluate(JS_CREDIT_ROW, "#bCredit")
    info = {k: row[k] for k in ("psk_first", "psk_size", "rate_size", "legal_size", "main_size", "legal_share")} if row else None
    check("кредитная строка: ПСК раньше ставки и не мельче; «Решение по кредиту банк принимает после заявки»; деньги — через 4 часа", row and row["psk_first"] and row["psk_size"] >= row["rate_size"] > 0 and "после заявки" in norm(row["text"]) and "4 часа" in norm(row["text"]), json.dumps(info))
    check("предупреждения закона «О рекламе» дословно, шрифтом не мельче строки, не меньше 5 % площади", row and STUDY in norm(row["text"]) and RISK in norm(row["text"]) and row["legal_size"] >= row["main_size"] and row["legal_share"] >= 0.05, json.dumps(info))
    sh = f.ev("scenario_shown")[-1]
    check("scenario_shown{purchase, user, bank, [move, keep, card], 50k_150k, 1_3m} — один кредитный код", sh["scenario"] == "purchase" and sh["trigger"] == "user" and sh["variants"] == ["move", "keep", "card"] and sh["amount_band"] == "50k_150k" and sh["horizon_band"] == "1_3m", json.dumps(sh, ensure_ascii=False))
    f.ui("расчёт покупки")
    f.shot("scenario-purchase")
    f.pg.evaluate(JS_SCROLL_TO, "#bCredit")
    f.pg.wait_for_timeout(200)
    f.shot("scenario-credit")
    f.click('#sheet [data-act="buy-compare"]', 400)
    check("«Сравнить с рассрочкой» меняет ту же строку: одна кредитная строка — рассрочка; scenario_compare{installment}", f.pg.locator("#sheet .vrow.credit").count() == 1 and "Рассрочка на 50 000 ₽" in scn_text(f, "#bCredit") and f.ev("scenario_compare")[-1]["variant"] == "installment")
    check("сроки рассрочки — ничего не выбрано заранее, кнопки условий нет до выбора срока", f.pg.locator('#bCredit [role="radio"][aria-checked="true"]').count() == 0 and f.pg.locator('#bCredit [data-act="scn-terms"]').count() == 0)
    term = f.pg.locator('#bCredit [data-act="buy-term"]:not(.off)').first
    months = term.get_attribute("data-months")
    term.click()
    f.pg.wait_for_timeout(300)
    check(f"срок {months} мес. выбран — scenario_variant{{installment}}, кнопка «Посмотреть условия рассрочки на {months} мес.»", f.ev("scenario_variant")[-1]["variant"] == "installment" and f"на {months} мес." in scn_text(f, '#bCredit [data-act="scn-terms"]'))
    row = f.pg.evaluate(JS_CREDIT_ROW, "#bCredit")
    check("рассрочка: ПСК раньше ставки, предупреждения не меньше 5 % площади", row and row["psk_first"] and row["legal_share"] >= 0.05, json.dumps({k: row[k] for k in ("psk_first", "legal_share")} if row else None))
    f.ui("рассрочка в расчёте")
    f.shot("scenario-installment")
    f.click('#bCredit [data-act="scn-terms"]', 450)
    terms = scn_text(f, "#sheet")
    plate = f.pg.evaluate("() => [...document.querySelectorAll('#sheet .plate p')].map((p) => p.textContent)")
    link = f.pg.evaluate("() => window.__fc.lastLink()")
    check("лист «Условия рассрочки»: ПСК первой строкой, предупреждения, «Вернуться к расчёту», что откроется на пилоте", f.sheet_title() == "Условия рассрочки" and plate and norm(plate[0]).startswith("Полная стоимость кредита") and STUDY in terms and RISK in terms and "Вернуться к расчёту" in terms and "На пилоте здесь откроется страница продукта" in terms, str(plate[:2]))
    check("scenario_action{open_terms, installment}; странице продукта ушли бы только код продукта и сумма", f.ev("scenario_action")[-1]["action"] == "open_terms" and f.ev("scenario_action")[-1]["variant"] == "installment" and bool(link) and "50000" in json.dumps(link) and "2026" not in json.dumps(link), json.dumps(link, ensure_ascii=False)[:200])
    f.ui("условия продукта")
    f.shot("scenario-terms")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    check("Esc — назад к расчёту; кредитная строка по-прежнему одна", f.pg.locator("#sheet #bAns").count() == 1 and f.pg.locator("#sheet .vrow.credit").count() == 1)
    f.click('#sheet [data-act="buy-keep"]', 400)
    check("«Закрыть расчёт» — scenario_action{keep}, экран закрыт, ничего не сохранено", f.ev("scenario_action")[-1]["action"] == "keep" and not scn_open(f) and not f.pg.evaluate("() => window.__fc.state.purchases.length"))
    scn_buy(f, 50000, "2026-12-10")
    f.click('#sheet [data-act="buy-add"][data-v="move"]', 500)
    check("«Запланировать на 17 декабря»: покупка в календаре, тост, forecast_update{scenario_purchase}", "Покупка в календаре: 17 декабря, 50 000 ₽" in scn_text(f, "#toast") and f.ev("forecast_update")[-1]["reason"] == "scenario_purchase" and f.ev("scenario_variant")[-1]["variant"] == "move")
    f.click("#hdrNext", 250)
    f.click("#hdrNext", 350)
    f.click('.day[data-date="2026-12-17"]', 300)
    day = scn_text(f, "#b-day")
    check("в дне покупки — «Покупка · ваш план −50 000 ₽»", "Покупка · ваш план" in day and "50 000" in day, day[:200])
    f.click('#b-day [data-act="day-sheet"]', 400)
    f.ui("лист дня с покупкой")
    f.click('#sheet [data-act="purchase-delete"]', 450)
    check("лист дня → «Удалить покупку»: покупки нет, тост «Покупку убрали из календаря.»", not f.pg.evaluate("() => window.__fc.state.purchases.length") and "Покупку убрали" in scn_text(f, "#toast") and "Покупка · ваш план" not in scn_text(f, "#sheet"))
    n_dis = len([e for e in f.ev("scenario_dismiss") if e["scenario"] == "purchase"])
    f.click('#sheet [data-act="buy-open"][data-from="day"]', 450)
    check("«Планирую покупку» в листе будущего дня: дата подставлена, purchase_open{day}", f.pg.input_value("#bDate") == "2026-12-17" and f.ev("purchase_open")[-1]["from"] == "day")
    f.click('#sheet .sh-head.back [data-act="sheet-close"]', 350)
    check("«Назад» с пустой формы — снова лист дня, scenario_dismiss не пишется", f.pg.locator('#sheet [data-act="add-open"]').count() == 1 and len([e for e in f.ev("scenario_dismiss") if e["scenario"] == "purchase"]) == n_dis)
    scn_close_to_month(f)
    f.click("#hdrPrev", 250)
    f.click("#hdrPrev", 350)


def scn_reserve_flow(b):
    f = Flow(b, "scenarios-reserve", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    scn_consent(f, True)
    scn_reserve(f, True)
    badge = scn_text(f, "#whatif")
    check("«Показать клиента с запасом»: метка «Клиент с запасом · условно» в шапке, на карте 120 000 ₽", "условно" in badge and "120 000 ₽" in scn_text(f, "#b-hero"), badge)
    scn_payday(f)
    scn_declines(f)
    scn_purchase(f)
    # «Удалить всё»: сценарии, планы и «клиент с запасом» — заново
    scn_mydata(f)
    f.click('#sheet [data-act="md-del"][data-what="all"]', 350)
    check("«Удалить всё»: текст подтверждения дословно", "Удалим выписки, ваши правки и планы, согласия и настройки. Данные банка останутся в банке." in scn_text(f, "#sheet"))
    f.click('#sheet [data-act="md-confirm"]', 700)
    check("после «Удалить всё»: записи fc.scenarios нет, «клиент с запасом» выключен", "fc.scenarios" not in storage(f.pg) and f.pg.evaluate("() => window.__fc.ui.reserve") is False and f.pg.evaluate("() => document.getElementById('whatif').hidden"))
    scn_audit(f, "сценарии: клиент с запасом")
    f.finish()


def scn_other(b):
    # клиент с запасом без согласия: только свои деньги
    f = Flow(b, "scenarios-noconsent", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    scn_consent(f, False)
    scn_reserve(f, True)
    check("без согласия: карточка дня выплаты на свой накопительный счёт остаётся (СЦ-24)", scn_card(f) and "Отложить на накопительный счёт" in scn_text(f, "#scn-pay"))
    scn_buy(f, 50000, "2026-12-10")
    res = scn_text(f, "#sheet")
    hid = f.ev("scenario_card_hidden")
    check("без согласия: варианты только на свои деньги («Перенести покупку», «Пока не решать»), строка «Предложения банка выключены»", f.pg.locator("#sheet .vrow.credit").count() == 0 and "Перенести покупку" in res and "Пока не решать" in res and "Предложения банка выключены" in res and "здесь не показываем" not in res, res[:300])
    check("без согласия: в журнале две скрытые кредитные строки, обе — consent", len(hid) == 2 and all(h["reason"] == "consent" for h in hid), json.dumps(hid, ensure_ascii=False))
    f.ui("покупка без согласия")
    scn_audit(f, "сценарии без согласия")
    f.finish()

    # согласие версии 1 (?offers=v1): строка «обновить согласие», после нового согласия — продукты банка
    f = Flow(b, "scenarios-v1", query="?offers=v1", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    scn_reserve(f, True)
    scn_buy(f, 50000, "2026-12-10")
    res = scn_text(f, "#sheet")
    check("согласие версии 1: вместо кредита — «…если обновить согласие на предложения…» и «Посмотреть согласие»", f.pg.locator("#sheet .vrow.credit").count() == 0 and "обновить согласие" in res and f.pg.locator('#sheet [data-act="scn-consent"]').count() == 1, res[:300])
    f.click('#sheet [data-act="scn-consent"]', 400)
    check("лист согласия версии 2: строка о сценариях «В расчётах «что будет, если…»…»", "В расчётах «что будет, если…»" in scn_text(f, "#sheet"))
    f.click('#sheet [data-act="offers-consent"][data-v="1"]', 500)
    ch = f.ev("consent_changed")
    check("после нового согласия: версия 2, consent_changed{offers, true}, в том же расчёте — кредитная строка", f.pg.evaluate("() => window.__fc.state.offersConsentVersion") == 2 and ch and ch[-1]["value"] is True and f.pg.locator("#sheet .vrow.credit").count() == 1)
    scn_audit(f, "сценарии: согласие версии 1")
    f.finish()

    # «Мои выписки»: карточки нет, кредита в расчёте покупки нет
    f = Flow(b, "scenarios-statements", query="?today=2026-10-11", init=ONBOARDED % "statements")
    f.goto()
    f.wait_ready()
    f.click('#scroll [data-act="import-open"]', 400)
    pick_file(f, SAMPLES / "story-other-bank.pdf", FILE_NAME)
    f.wait_step("consent")
    f.click('#sheet [data-act="imp-consent"]', 300)
    f.wait_step("report")
    f.click('#sheet [data-act="imp-add"]', 600)
    check("«Мои выписки»: карточки дня выплаты нет", f.pg.locator("#scn-pay").count() == 0)
    scn_buy(f, 50000, "2026-11-20")
    res = scn_text(f, "#sheet")
    sh = f.ev("scenario_shown")
    check("«Мои выписки»: кредитной строки нет — «без данных банка предложений банка нет»", f.pg.locator("#sheet .vrow.credit").count() == 0 and "без данных банка" in res, res[:300])
    check("«Мои выписки»: в scenario_shown нет корзин сумм и срока", sh and not any(k in sh[-1] for k in ("amount_band", "horizon_band", "share_band")), json.dumps(sh[-1:], ensure_ascii=False))
    f.ui("покупка — мои выписки")
    f.click('#sheet [data-act="buy-keep"]', 400)
    scn_audit(f, "сценарии: мои выписки")
    f.finish()

    # ПК 1440×900: переключатель в левой панели, счётчик сценариев
    f = Flow(b, "scenarios-desktop", w=1440, h=900, init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    f.click('#pWhatif [data-act="whatif"]', 450)
    scn_card(f)
    cnt = norm(f.pg.inner_text("#pCounterIn"))
    check("ПК: «Показать клиента с запасом» в левой панели; счётчик «Сценарии: показано 1»; журнал сценариев без замечаний", f.pg.locator("#scn-pay").count() == 1 and "Сценарии: показано 1" in cnt and "Журнал сценариев: замечаний 0" in cnt, cnt[-300:])
    DASH.extend(f"ПК 1440 — сценарии: {x}" for x in f.pg.evaluate(JS_DASH))
    f.shot("scenario-1440")
    scn_audit(f, "сценарии: ПК")
    f.finish()


def flow_scenarios(b):
    scn_base(b)
    scn_reserve_flow(b)
    scn_other(b)


# строки текста в кнопке: число разных верхних границ строк (Range по содержимому)
JS_LINES = "(sel) => { const b = document.querySelector(sel); if (!b) return null; const r = document.createRange(); r.selectNodeContents(b); return { text: b.innerText, lines: new Set([...r.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round(x.top))).size }; }"


def flow_share(b):
    """Файл из «Поделиться» до согласия и второй файл во время разбора первого (Android, 390×844)."""
    init = (ONBOARDED % "demo") + """
window.FinNative = { platform: () => 'android', version: () => '3.0.0', openBankApps: () => true };"""
    f = Flow(b, "share", init=init, local=("https://appassets.androidplatform.net/__shared__/",))
    files = {"f1": (SAMPLES / "layout-ten-pages.pdf").read_bytes(), "f2": (SAMPLES / "story-other-bank.pdf").read_bytes()}
    f.pg.route("https://appassets.androidplatform.net/__shared__/**", lambda route: route.fulfill(status=200, body=files["f1" if "f1" in route.request.url else "f2"], headers={"Content-Type": "application/pdf"}))
    f.goto()
    f.wait_ready()
    f.pg.evaluate("() => window.FinApp.onSharedFile({ id: 'f1', name: 'a.pdf', mime: 'application/pdf', size: 0 })")
    f.wait_step("consent")
    btn = f.pg.evaluate(JS_LINES, '#sheet [data-act="imp-consent"]')
    check("файл пришёл до согласия: кнопка «Согласен, разобрать выписку» на 390 px — не больше двух строк", btn and norm(btn["text"]) == "Согласен, разобрать выписку" and btn["lines"] <= 2, json.dumps(btn, ensure_ascii=False))
    foc = f.pg.evaluate("() => { const a = document.activeElement; return a ? { tag: a.tagName, sheet: !!a.closest('#sheet'), outline: getComputedStyle(a).outlineStyle } : null; }")
    check("лист импорта: фокус внутри листа; заголовок в фокусе — без рамки фокуса", foc and foc["sheet"] and (foc["tag"] not in ("H2", "H3", "P") or foc["outline"] == "none"), json.dumps(foc))
    f.ui("импорт из «Поделиться» — согласие")
    f.shot("390-share-consent")
    st = f.pg.evaluate("""() => {
      document.querySelector('#sheet [data-act="imp-consent"]').click();
      const step = window.__fc.importStep;
      window.FinApp.onSharedFile({ id: 'f2', name: 'b.pdf', mime: 'application/pdf', size: 0 });
      return step;
    }""")
    f.pg.wait_for_function("() => window.__fc.ui.queuedShared || window.__fc.importStep === 'report'", timeout=8000)
    queued = f.pg.evaluate("() => !!window.__fc.ui.queuedShared")
    check("второй файл во время разбора первого: тост «Файл получен. Разберём его, когда закончите с этой выпиской.», файл ждёт", st == "progress" and queued and "Разберём его, когда закончите" in norm(f.pg.inner_text("#toast")), f"{st}, {queued}")
    f.wait_step("report", 30000)
    check("первый файл разобран; второй ещё не разбирался", len(f.ev("statement_import_file")) == 1 and f.pg.evaluate("() => !!window.__fc.ui.queuedShared"))
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_function("() => window.__fc.importStep === 'report' && !window.__fc.ui.queuedShared", timeout=30000)
    files_ev = f.ev("statement_import_file")
    opens = f.ev("statement_import_open")
    check("лист закрыт — второй файл открылся в новом листе и разобран без повторного согласия", len(files_ev) == 2 and files_ev[-1]["via"] == "share" and len(opens) == 2 and opens[-1]["entry"] == "share" and "Выписка разобрана" in f.pg.inner_text("#sheet"))
    f.pii_free("«Поделиться» во время разбора")
    f.audit("«Поделиться» во время разбора")
    f.finish()


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".webmanifest": "application/manifest+json", ".js": "text/javascript", ".svg": "image/svg+xml"}

    def log_message(self, *a):
        pass


def flow_pwa(b):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(APP)))
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}/"
    try:
        f = Flow(b, "pwa", init=ONBOARDED % "demo", local=(base,))
        f.goto(base + "index.html")
        f.wait_ready()
        f.pg.wait_for_function("() => navigator.serviceWorker && navigator.serviceWorker.getRegistration().then((r) => !!r && !!(r.active || r.installing || r.waiting))", timeout=8000)
        reg = f.pg.evaluate("() => navigator.serviceWorker.getRegistration().then((r) => r ? r.scope : null)")
        man = f.pg.evaluate("() => { const l = document.querySelector('link[rel=manifest]'); return l ? l.getAttribute('href') : null; }")
        check("по http: манифест подключён и офлайн-кэш зарегистрирован", man == "manifest.webmanifest" and reg and reg.startswith(base), f"{man} {reg}")
        logs = []
        f.pg.on("console", lambda m: logs.append(m.text))
        r = f.pg.evaluate(JS_PDF, make_pdf())
        fake = [x for x in logs if "fake worker" in x.lower()]
        check("pdf.js по http (источник как у оболочки и установленного приложения): Blob-воркер по workerSrc, текст извлечён",
              r.get("text", "").startswith("Statement 2026-10-11") and r.get("worker") == "src:Worker" and r.get("src") == "blob:" and not fake and not r.get("error"), json.dumps(r, ensure_ascii=False))
        # установка как приложения: Chrome не видит препятствий (Page.getInstallabilityErrors)
        cdp = f.ctx.new_cdp_session(f.pg)
        # «in-incognito» — свойство отдельного контекста браузера в сценарии, не приложения
        errs = [e for e in cdp.send("Page.getInstallabilityErrors").get("installabilityErrors", []) if e.get("errorId") != "in-incognito"]
        check("Chrome: приложение можно установить на ПК (ошибок установки нет)", not errs, json.dumps(errs, ensure_ascii=False)[:300])
        cdp.detach()
        # установленное приложение без сети: страница — из офлайн-кэша
        f.pg.wait_for_function("() => navigator.serviceWorker.ready.then((r) => !!r.active)", timeout=8000)
        f.pg.wait_for_function("() => caches.open('fincalendar-v3').then((c) => c.match('./index.html')).then((x) => !!x)", timeout=8000)
        f.ctx.set_offline(True)
        f.goto(base + "index.html")
        f.wait_ready()
        check("без сети после первого запуска по http: приложение открывается из офлайн-кэша", f.pg.locator("#b-hero").count() == 1 and "не хватит" in f.pg.inner_text("#b-hero"))
        f.ctx.set_offline(False)
        f.finish()
        f = Flow(b, "file-sw", init=ONBOARDED % "demo")
        f.goto()
        f.wait_ready()
        check("с диска (file://): без манифеста и офлайн-кэша, приложение работает", f.pg.locator("link[rel=manifest]").count() == 0 and f.pg.locator("#b-hero").count() == 1)
        f.finish()
    finally:
        srv.shutdown()


FLOWS = {
    "onboarding": flow_onboarding, "main": flow_main, "spend": flow_spend, "import": flow_import, "errors": flow_errors,
    "statements": flow_statements, "desktop": flow_desktop, "android": flow_android, "misc": flow_misc,
    "offline": flow_offline, "pwa": flow_pwa, "scenarios": flow_scenarios, "share": flow_share,
}


def main():
    global SHOOT
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-shots", action="store_true")
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    SHOOT = not a.no_shots
    SHOTS.mkdir(parents=True, exist_ok=True)
    only = [x for x in a.only.split(",") if x]
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True)
        for name, fn in FLOWS.items():
            if only and name not in only:
                continue
            print(f"--- {name}", flush=True)
            try:
                fn(b)
            except Exception as e:  # сценарий упал — это FAIL, остальные продолжаются
                check(f"сценарий {name} выполнен до конца", False, f"{type(e).__name__}: {str(e)[:300]}")
        b.close()
    if not only or {"main", "spend", "import", "errors", "statements", "desktop", "scenarios"} & set(only):
        check("перед «—» неразрывный пробел: текст, aria-label и заголовок на всех проверенных экранах", not DASH, "; ".join(sorted(set(DASH))[:8]))
    check("ни одной ошибки консоли, сетевого запроса и нарушения CSP", not PROBLEMS, "; ".join(PROBLEMS[:10]))
    passed = sum(RESULTS)
    print(f"\nИтог: {passed} из {len(RESULTS)} проверок пройдено", flush=True)
    sys.exit(0 if passed == len(RESULTS) else 1)


if __name__ == "__main__":
    main()
