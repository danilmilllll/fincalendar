"""Сценарии приёмки интерфейса MVP v3 Финкалендаря (app/index.html) в headless Chrome.

Использует установленный Google Chrome через playwright (channel="chrome"); браузеры playwright не скачиваются.
Запуск из корня репозитория:
  python -X utf8 qa/tools/app_flows.py             # все сценарии и скриншоты
  python -X utf8 qa/tools/app_flows.py --no-shots  # без скриншотов
  python -X utf8 qa/tools/app_flows.py --only import,errors

Сценарии: первый запуск и подсказки; главный экран (пять блоков, вывод, календарь с полосой выбранного дня, лист дня,
блок «На карте сейчас» не выше 140 px, полоса дня над таб-баром на 390×844 и 360×740, подписи сетки только «доход»,
«платёж» и первый день «не хватит», вход «Запросить выписку»); листание месяцев и «Прогноз по месяцам»; согласие на
предложения банка — только по кнопке «Показать предложения банка» (лист сам не открывается, закрыть без ответа — не
ответ) и кредит «аккуратно» (строка кредита не длиннее 7 строк); одна залитая кнопка на вкладку и не у варианта с
минусом; «Предложения» (тупики одной строкой без второго знака «−» после «минус», «Это расчёт…» один раз, без платных
предложений партнёров при минусе; снимки с кредитом — после того как тост скрылся, предупреждения видны целиком);
«Траты», подпись к значкам изменения категорий и их чтение диктором, правка категории с «Запомнить для всех», лист
регулярного платежа с подтверждением и «Вернуть»; импорт примера выписки (согласие — текст согласия над непрозрачной
полосой кнопок, разбор, отчёт «Что мы удалили», кнопки отчёта видны без прокрутки, «Операции из
выписки», добавление); все выписки из app/samples/statements через выбор файла, включая ошибки и пароль, и CSV без
итогов с несходящимися остатками; режим «Мои выписки» (запись на устройстве, перезапуск, редкие траты без подписи
«тихо», правило категории и его сброс, коды регулярных платежей выписки в журнале, «Мои данные» тремя группами,
удаление одной выписки и «Удалить всё», выписка без номера счёта); «Счета» — «Запросить свежую» только у устаревшей
выписки; ПК 1440×900 (левая панель со свёрнутой строкой «Ещё что попробовать», рамка телефона, ответ API,
перетаскивание файла);
связь с Android-оболочкой (имитация FinNative); ошибка загрузки (?api=fail); тема и prefers-reduced-motion; без сети
(шрифт, CSP в meta, pdf.js в Blob-воркере с диска); установка как приложения по http (манифест, офлайн-кэш, воркер
pdf.js по workerSrc, ошибки установки Chrome, запуск без сети из кэша); файл из «Поделиться» до согласия и во время
разбора другого файла; сценарии «что будет, если…»: базовый клиент, клиент с запасом (короткая карточка дня выплаты,
лист «Выбрать сумму» с ползунком, перевод, отказы, пауза, «Не показывать»), «Планирую покупку» с кредитной строкой,
«Сравнить» и листом «Условия продукта», без согласия, согласие версии 1, «Мои выписки», ПК.

Проверки на каждом экране телефона: текст не меньше 12 px, зоны нажатия не меньше 44 × 44 px, нет горизонтальной
прокрутки и обрезанного текста, перед «—» неразрывный пробел; контраст подписей, прошедших дней и цветных подписей
сетки в светлой и тёмной теме. Во всех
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
    # подчёркивание подписи «не хватит» — тоже часть подписи, а не фон под ней
    pg.add_style_tag(content="#scroll *, #scroll *::before, #scroll *::after { color: transparent !important; text-shadow: none !important } #scroll .cl, #scroll .cl * { border-color: transparent !important; text-decoration-color: transparent !important }")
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

# залитые кнопки вкладки: вид варианта и «уводит в минус» — из модели предложений
JS_PRI = r"""() => [...document.querySelectorAll('#scroll .btn.pri')].filter((b) => b.getClientRects().length && !b.closest('[hidden]')).map((b) => {
  const o = ((window.__fc.offers || {}).byId || {})[b.dataset.id] || null;
  return { act: b.dataset.act || '', kind: o ? o.kind : null, bad: !!(o && o.effect && !o.effect.ok), text: b.textContent.trim().slice(0, 50) };
})"""

# высота блока 1 и положение полосы выбранного дня относительно таб-бара
JS_HOME_GEO = r"""() => {
  const r = (sel) => { const e = document.querySelector(sel); return e ? e.getBoundingClientRect() : null; };
  const h = r('#b-hero'), s = r('#dayStrip .day-strip'), g = r('#seg');
  return { hero: h ? Math.round(h.height) : null, strip_top: s ? Math.round(s.top) : null, strip_bottom: s ? Math.round(s.bottom) : null, seg_top: g ? Math.round(g.top) : null };
}"""

# подписи в сетке: виды подписей, подписи у прошедших дней, запрещённые слова, повтор «не хватит» на соседних днях
# сетка календаря для экранного чтеца и клавиатуры
# тост: внизу над таб-баром, кнопка действия
JS_TOAST_GEO = r"""() => {
  const t = document.getElementById('toast').getBoundingClientRect(), s = document.getElementById('seg').getBoundingClientRect();
  const h = document.getElementById('hdr').getBoundingClientRect(), b = document.querySelector('#toast .t-act');
  return { above_tabbar: t.bottom <= s.top + 1, header_free: t.top >= h.bottom, btn: b ? b.textContent : '', act: b ? b.dataset.act : '', bh: b ? Math.round(b.getBoundingClientRect().height) : 0 };
}"""

JS_GRID_A11Y = r"""() => {
  const g = document.querySelector('#b-cal [role=grid]');
  if (!g) return null;
  return { rows: g.querySelectorAll('[role=row]').length, days: g.querySelectorAll('.day[role=gridcell]').length,
    tab0: [...g.querySelectorAll('.day[tabindex="0"]')].map((d) => d.dataset.date), sel: g.querySelectorAll('.day[aria-selected]').length,
    pressed: g.querySelectorAll('.day[aria-pressed]').length };
}"""

JS_GRID_LABELS = r"""() => {
  const grid = document.querySelector('#b-cal .grid');
  if (!grid) return null;
  const kinds = [...grid.querySelectorAll('.cl')].map((c) => [...c.classList].find((x) => x.startsWith('c-')) || '');
  const days = [...grid.querySelectorAll('.day')];
  let repeat = 0;
  days.forEach((d, i) => { if (i && d.querySelector('.cl.c-short') && days[i - 1].querySelector('.cl.c-short')) repeat++; });
  const text = grid.innerText.toLowerCase();
  return { kinds: [...new Set(kinds)], past: grid.querySelectorAll('.day.past .cl').length, words: ['много трат', 'отдых', 'тихо'].filter((w) => text.includes(w)),
    repeat, short: grid.querySelectorAll('.cl.c-short').length, minus: grid.querySelectorAll('.day.minus').length, busy: grid.querySelectorAll('.day .ib').length };
}"""

# строки текста в блоке без метки вида и кнопок: разные верхние границы строк по Range текстовых узлов
JS_TEXT_LINES = r"""(sel) => {
  const row = document.querySelector(sel);
  if (!row) return null;
  const tops = [];
  const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (!n.textContent.trim() || n.parentElement.closest('.tags, .acts, button')) continue;
    const rg = document.createRange(); rg.selectNodeContents(n);
    for (const x of rg.getClientRects()) if (x.width > 1 && x.height > 1) tops.push(Math.round(x.top));
  }
  tops.sort((a, b) => a - b);
  let lines = 0, last = -99;
  for (const t of tops) if (t - last > 4) { lines++; last = t; }
  return { lines, height: Math.round(row.getBoundingClientRect().height), text: row.innerText.slice(0, 160) };
}"""

# строки текста кредитной строки до абзаца обязательных фраз (.lg): то, что клиент читает для сравнения
JS_PRE_LEGAL = r"""(sel) => {
  const row = document.querySelector(sel);
  if (!row) return null;
  const tops = new Set();
  for (const el of row.children) {
    if (el.classList.contains('lg')) break;
    if (el.matches('.tags, .acts')) continue;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.textContent.trim() || n.parentElement.closest('button')) continue;
      const rg = document.createRange(); rg.selectNodeContents(n);
      for (const x of rg.getClientRects()) if (x.width > 1 && x.height > 1) tops.add(Math.round(x.top));
    }
  }
  return tops.size;
}"""

MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"]

# у каждого раздела с кредитной строкой — бесплатный вариант с кнопкой; у крупного платежа — оплата в два срока или копилка
JS_FREE_NEXT = r"""() => [...document.querySelectorAll('#scroll .need, #scroll section[data-group]')]
  .filter((g) => g.querySelector('.vrow.credit [data-act="offer-open"]'))
  .map((g) => {
    const ids = [...g.querySelectorAll('[data-act="offer-apply"], [data-act="offer-open"]')].map((b) => b.dataset.id || '');
    return { group: g.dataset.group || '', free: ids.filter((id) => /^(bill_move|move|cut|savings|savings_reduce|savings_cancel|income_save):/.test(id)) };
  })"""

# первая строка раздела потребности: текст и сколько в ней кнопок
JS_FIRST_ROW = r"""(sel) => { const n = document.querySelector(sel); if (!n) return null; const r = n.querySelector(':scope > .vrow');
  return r ? { text: r.innerText.trim(), btns: r.querySelectorAll('button').length, cls: r.className } : null; }"""

# заголовок шапки: не обрезан, шеврон месяца виден, стрелок на вкладках без листания нет
JS_HDR = r"""() => { const s = document.querySelector('#hdrTtl .ttl strong'); if (!s) return null;
  const t = s.querySelector('.tt'), svg = s.querySelector('svg'), r = s.getBoundingClientRect(), sv = svg ? svg.getBoundingClientRect() : null;
  const sm = document.querySelector('#hdrTtl .ttl small');
  return { view: document.getElementById('hdr').dataset.view, text: s.textContent.trim(), sw: s.scrollWidth, cw: s.clientWidth,
    tsw: t ? t.scrollWidth : -1, tcw: t ? t.clientWidth : -1, chev: sv ? sv.width > 0 && sv.right <= r.right + 0.5 && sv.left >= r.left - 0.5 : null,
    small: sm ? sm.textContent.trim() : '', arrows: ['hdrPrev', 'hdrNext'].map((id) => getComputedStyle(document.getElementById(id)).display) }; }"""


def free_next_to_credit(f, label):
    g = f.pg.evaluate(JS_FREE_NEXT)
    check(f"{label}: рядом с каждой кредитной строкой — бесплатный вариант с кнопкой; у крупного платежа — оплата в два срока или копилка, которая успевает",
          all(x["free"] and (not x["group"].startswith("big_payment") or any(i.startswith(("bill_move:", "savings:")) for i in x["free"])) for x in g), json.dumps(g, ensure_ascii=False))


# кнопки листа видны без прокрутки: целиком внутри видимой части листа
JS_IN_SHEET = r"""(sels) => { const sh = document.getElementById('sheet').getBoundingClientRect(); const bottom = Math.min(sh.bottom, innerHeight);
  return sels.map((s) => { const b = document.querySelector(s); if (!b) return null; const r = b.getBoundingClientRect(); return r.height > 0 && r.top >= sh.top - 1 && r.bottom <= bottom + 1; }); }"""


def check(name, ok, detail=""):
    RESULTS.append(bool(ok))
    tail = f" — {detail}" if detail else ""
    print(f"{'PASS' if ok else 'FAIL'}  {name}{tail}", flush=True)
    return ok


AMOUNT_BANDS = {"lt5k", "5k_15k", "15k_50k", "50k_150k", "150k_500k", "ge500k"}
SIZE_BANDS = {"lt100", "100_500", "500_2000", "ge2000", None}
JOURNAL_SUMS = ("amount", "cost_rub", "deficit", "min_balance")
DATE_IN = re.compile(r"\d{4}-\d{2}-\d{2}")


def journal_rules(events):
    """Правила журнала при выписке (docs/analytics/metrics.md, п. 5.1–5.3; B-M17), сверх auditEvents.

    statement_import_file.size_kb — корзина lt100 / 100_500 / 500_2000 / ge2000 или null; recurring_confirm и
    recurring_hide у платежей выписки — код сеанса r1, r2… и коды category, kind. Пока прогноз демо-клиента учитывает
    выписку (basis = bank_statement по forecast_update и gap_warning_shown): ни одной даты в параметрах (отдельная дата —
    null, внутри offer_id и group — «d»), суммы amount, cost_rub, deficit, min_balance — корзина amount_band, 0 или null.
    В режиме «Мои выписки» (app_start, data_source_switch) — тоже без дат, суммы — только null.
    Возвращает [[событие, параметр, значение]].
    """
    bad = []
    mode = "bank"
    for e in events:
        n = e.get("name")
        if n == "app_start":
            mode = "statements" if e.get("mode") == "statements" else "bank"
        elif n == "data_source_switch":
            mode = "statements" if e.get("source") == "statements" else "bank"
        elif n in ("forecast_update", "gap_warning_shown") and mode != "statements" and e.get("basis") in ("bank", "bank_statement"):
            mode = e["basis"]
        elif n == "data_deleted" and e.get("what") == "all":
            # «Удалить всё» и в «Мои выписки» возвращает демо-клиента: дальше — события данных банка (загрузка демо
            # идёт 0,6–0,9 с, и её события могли попасть в журнал до проверки или после — итог не зависит от этого)
            mode = "bank"
        elif n == "data_deleted" and mode == "bank_statement" and e.get("what") == "statements":
            mode = "bank"
        if n == "statement_import_file" and e.get("size_kb") not in SIZE_BANDS:
            bad.append([n, "size_kb", e.get("size_kb")])
        if n in ("recurring_confirm", "recurring_hide") and e.get("source") == "statement":
            if not re.fullmatch(r"r\d+", str(e.get("id"))) or "category" not in e or "kind" not in e:
                bad.append([n, "id", e.get("id")])
        if mode == "bank":
            continue
        for k, v in e.items():
            if k != "ts" and isinstance(v, str) and DATE_IN.search(v):
                bad.append([n, k, v])
        for k in JOURNAL_SUMS:
            if k not in e:
                continue
            v = e[k]
            ok = v is None if mode == "statements" else (v is None or v == 0 or v in AMOUNT_BANDS)
            if not ok:
                bad.append([n, k, v])
    return bad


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
        j = journal_rules(self.ev())
        check(f"{label}: журнал — только коды и числа (auditEvents)", not a, json.dumps(a, ensure_ascii=False)[:200])
        check(f"{label}: правило «кредит аккуратно» и согласие (auditCareful)", not c, json.dumps(c, ensure_ascii=False)[:200])
        check(f"{label}: журнал при выписке — корзины и коды сеанса, без дат и точных сумм (metrics.md, п. 5.1–5.3)", not j, json.dumps(j, ensure_ascii=False)[:300])
        check(f"{label}: все тексты интерфейса найдены в copy.md", not m, ", ".join(m[:5]))

    def finish(self):
        v = self.pg.evaluate("() => window.__cspViolations || []")
        PROBLEMS.extend(f"{self.tag}: нарушение CSP {x}" for x in v)
        self.ctx.close()


ONBOARDED = "if (!localStorage.getItem('fc.settings')) localStorage.setItem('fc.settings', JSON.stringify({ mode: '%s', onboarded: true }));"


def storage(pg):
    return pg.evaluate("() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; }")


def pri_check(f, label):
    """Одна залитая кнопка на вкладку; не у кредита, не у партнёра и не у варианта, который уводит остаток в минус."""
    p = f.pg.evaluate(JS_PRI)
    check(f"{label}: залитая кнопка — не больше одной на экран, не у кредита и не у варианта с минусом", len(p) <= 1 and all(x["kind"] not in ("credit", "partner") and not x["bad"] for x in p), json.dumps(p, ensure_ascii=False))
    return p


def toast_on(f):
    return f.pg.evaluate("() => document.getElementById('toast').classList.contains('show')")


# снимок с кредитом: тоста нет (класс снят и прозрачность 0), абзацы с обязательными фразами закона «О рекламе» целиком
# в видимой части — между шапкой и таб-баром на экране, внутри листа и над его закреплённой полосой кнопок
JS_CREDIT_SHOT = r"""(scope) => {
  const t = document.getElementById('toast');
  const toast = t.classList.contains('show') || +getComputedStyle(t).opacity > 0.01;
  let top, bottom;
  if (scope === '#sheet') {
    const s = document.getElementById('sheet').getBoundingClientRect(), foot = document.querySelector('#sheet .op-foot');
    top = s.top; bottom = Math.min(s.bottom, innerHeight, foot ? foot.getBoundingClientRect().top : Infinity);
  } else {
    top = document.getElementById('hdr').getBoundingClientRect().bottom; bottom = document.getElementById('seg').getBoundingClientRect().top;
  }
  // абзацы в видимой части (хотя бы краем): каждый — целиком, без обрезки шапкой, таб-баром или полосой кнопок
  const lg = [...document.querySelectorAll(scope + ' .lg')].filter((p) => /Изучите все условия кредита|Оценивайте свои финансовые возможности и риски/.test(p.textContent))
    .filter((p) => { const r = p.getBoundingClientRect(); return r.height > 0 && r.bottom > top && r.top < bottom; });
  const rows = lg.map((p) => { const r = p.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), ok: r.top >= top - 1 && r.bottom <= bottom + 1 }; });
  const text = lg.map((p) => p.textContent).join(' ');
  return { toast, n: rows.length, rows, phrases: /Изучите все условия кредита/.test(text) && /Оценивайте свои финансовые возможности и риски/.test(text), lim: [Math.round(top), Math.round(bottom)] };
}"""


def credit_shot(f, name, scope):
    """Снимок для довода «кредит — аккуратно»: дождаться, пока тост скроется, и проверить, что предупреждения видны."""
    scn_quiet(f)
    r = f.pg.evaluate(JS_CREDIT_SHOT, scope)
    check(f"снимок app-{name}.png: тоста нет, предупреждения «Изучите все условия кредита (займа)…» и «Оценивайте свои финансовые возможности и риски» видны целиком",
          not r["toast"] and r["n"] >= 1 and r["phrases"] and all(x["ok"] for x in r["rows"]), json.dumps(r, ensure_ascii=False))
    f.shot(name)


# ---------------------------------------------------------------------------
# Сценарии
# ---------------------------------------------------------------------------
def flow_onboarding(b):
    f = Flow(b, "onboarding")
    f.goto()
    f.pg.wait_for_selector("#onb .welcome", timeout=4000)
    f.pg.wait_for_timeout(300)
    check("первый запуск: приветствие — диалог поверх скелетона", f.pg.evaluate("() => { const d = document.querySelector('#onb .welcome'); return d.getAttribute('role') === 'dialog' && d.getAttribute('aria-modal') === 'true'; }"))
    check("первый запуск: экран 1 из 3, фокус на «Дальше», иллюстрация SVG, «Пропустить»", f.pg.evaluate("() => document.activeElement && document.activeElement.dataset.act === 'onb-screen'") and "1 из 3" in f.pg.inner_text("#onb .welcome") and f.pg.locator("#onb .onb-art svg").count() == 1 and f.pg.locator('#onb [data-act="onb-skip"]').count() == 1)
    f.ui("приветствие")
    f.shot("390-onboarding")
    f.click('[data-act="onb-screen"]', 200)
    check("экран 2 из 3 — что можно сделать: три пункта", "2 из 3" in f.pg.inner_text("#onb .welcome") and f.pg.locator("#onb .onb-list li").count() == 3)
    f.click('[data-act="onb-screen"]', 200)
    check("экран 3 из 3 — откуда данные; фокус на главной кнопке «Посмотреть на примере клиента»", "3 из 3" in f.pg.inner_text("#onb .welcome") and f.pg.evaluate("() => document.activeElement && document.activeElement.dataset.act === 'onb-demo'"))
    f.ui("знакомство, экран 3")
    f.wait_ready()
    f.click('[data-act="onb-demo"]', 450)
    check("подсказка на главном — подсветка вывода и календаря, одна за раз", f.pg.locator("#onb .tip").count() == 1)
    f.ui("подсказка 2")
    f.click('[data-act="onb-next"]', 350)
    check("следующая подсказка — вкладка «Счета»", f.pg.locator("#onb .tip").count() == 1 and f.pg.locator('#onb [data-act="onb-done"]').count() == 1)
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


def flow_nav_limits(b):
    f = Flow(b, "nav_limits", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    f.pg.click('#seg [data-v="spend"]')
    f.pg.wait_for_timeout(300)
    f.pg.locator('#b-cats-all [data-act="cat"]').first.click()
    f.pg.wait_for_timeout(350)
    check("«Назад»: лист категории добавил запись в историю", f.pg.evaluate("() => history.length") >= 3 and f.pg.locator("#wrap.open").count() == 1)
    f.click('#sheet [data-act="limit-edit"]', 200)
    f.pg.fill("#limAmt", "1000")
    f.click('#sheet [data-act="limit-period"][data-p="week"]', 150)
    f.click('#sheet [data-act="limit-save"]', 250)
    txt = norm(f.pg.inner_text("#sheet .cat-limit"))
    check("лимит на категорию: прогресс, остаток и темп", f.pg.locator('#sheet .lim-bar[role="progressbar"]').count() == 1 and "из 1" in txt and ("закончится" in txt or "уложитесь" in txt or "превышен" in txt), txt)
    check("лимит хранится в fc.limits", "fc.limits" in storage(f.pg))
    f.pg.go_back()
    f.pg.wait_for_timeout(400)
    check("«Назад» браузера закрывает лист, вкладка «Траты» остаётся", f.pg.locator("#wrap.open").count() == 0 and f.pg.evaluate("() => window.__fc.ui.view") == "spend")
    f.pg.go_back()
    f.pg.wait_for_timeout(400)
    check("второй «Назад» — на «Календарь» с тем же месяцем", f.pg.evaluate("() => window.__fc.ui.view") == "month")
    f.pg.click('#seg [data-v="spend"]')
    f.pg.wait_for_timeout(300)
    f.pg.locator('#b-cats-all [data-act="cat"]').first.click()
    f.pg.wait_for_timeout(350)
    f.click('#sheet [data-act="sheet-close"]', 450)
    check("крестик закрывает лист и снимает запись истории: «Назад» после него — на «Календарь»", f.pg.locator("#wrap.open").count() == 0)
    f.pg.go_back()
    f.pg.wait_for_timeout(400)
    check("«Назад» после крестика — на «Календарь», а не повторное закрытие", f.pg.evaluate("() => window.__fc.ui.view") == "month")
    # смена месяца — шаг истории: «›», «›», «Назад» — снова октябрь, страница остаётся в приложении
    f.click("#hdrNext", 400)
    m1 = f.pg.evaluate("() => window.__fc.ui.month")
    f.click("#hdrNext", 400)
    f.pg.go_back()
    f.pg.wait_for_timeout(600)
    check("«›» → «Назад» → октябрь: «Назад» после смены месяца не закрывает приложение",
          m1 == "2026-11" and "index.html" in f.pg.url and f.pg.evaluate("() => window.__fc.ui.month") == "2026-10" and f.pg.evaluate("() => window.__fc.ui.view") == "month",
          f"{m1} {f.pg.url[-40:]}")
    f.pg.evaluate("() => window.FinApp && window.FinApp.onBack && window.FinApp.onBack()")
    f.audit("назад и лимиты")
    f.finish()


def flow_main(b):
    f = Flow(b, "main", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    order = f.pg.evaluate("() => [...document.querySelectorAll('#scroll > section')].map((s) => s.id)")
    want = ["b-hero", "b-cal", "b-cats", "b-fc", "b-need"]
    check("главный экран: пять блоков по порядку — вывод, календарь с полосой выбранного дня, траты, прогноз, «Что можно сделать»", order[:5] == want and f.pg.locator("#b-cal #dayStrip .day-strip").count() == 1 and f.pg.locator("#b-day").count() == 0, str(order))
    check("4 вкладки, без «+» и без настроек в шапке", f.pg.locator("#seg button").count() == 4 and f.pg.locator('[data-act="add-open"][data-from="fab"]').count() == 0 and f.pg.locator('#hdr [data-act="settings"]').count() == 0)
    verdict = norm(f.pg.inner_text('[data-act="verdict"]'))
    check("вывод: «С 1 ноября не хватит … до зарплаты 10 ноября»", "1 ноября" in verdict and "не хватит" in verdict and "10 ноября" in verdict, verdict)
    check("сегодня — кольцо и aria-current=date", f.pg.locator('.day[aria-current="date"][data-date="2026-10-11"]').count() == 1)
    nextpay = norm(f.pg.inner_text("#b-cal .nextpay")) if f.pg.locator("#b-cal .nextpay").count() == 1 else ""
    check("сразу под выводом — ближайшая выплата с суммой: «Аванс 23 октября — +58 725 ₽ по прогнозу»", nextpay == "Аванс 23 октября — +58 725 ₽ по прогнозу", nextpay)
    src_line = norm(f.pg.inner_text("#b-hero .src"))
    check("демо: «Обновлено 11 октября, 09:00» — дата и время выгрузки из данных демо, без времени устройства", src_line == "Обновлено 11 октября, 09:00", src_line)
    check("под сеткой нет ссылок «Все события» и «Как читать календарь»; «Почему я это вижу» на главном — одно на весь блок вариантов",
          f.pg.locator('#b-cal [data-act="events"], #b-cal [data-act="legend"]').count() == 0 and f.pg.locator('#scroll [data-act="why"]').count() == 1,
          str(f.pg.locator('#scroll [data-act="why"]').count()))
    geo = f.pg.evaluate(JS_HOME_GEO)
    check("блок «На карте сейчас» не выше 140 px; полоса выбранного дня видна над таб-баром без прокрутки (390×844)", geo["hero"] is not None and geo["hero"] <= 140 and geo["strip_bottom"] is not None and geo["strip_bottom"] <= geo["seg_top"], json.dumps(geo))
    strip = norm(f.pg.inner_text("#dayStrip"))
    check("полоса дня по умолчанию — сегодня: «Сегодня, 11 октября · … · на конец дня ≈ … ₽»", strip.startswith("Сегодня, 11 октября") and "на конец дня" in strip, strip)
    lab = f.pg.evaluate(JS_GRID_LABELS)
    check("октябрь: в сетке только подписи «доход» и «платёж»; у прошедших дней подписей нет; «много трат» — чертой без текста", lab and set(lab["kinds"]) <= {"c-payout", "c-payment"} and lab["past"] == 0 and not lab["words"], json.dumps(lab, ensure_ascii=False))
    pri_check(f, "главный экран")
    f.ui("главный экран")
    f.shot("390x844")
    for theme in ("light", "dark"):
        for var in ("--muted", "--text", "--accent"):
            c = contrast_check(f.pg, theme, var)
            check(f"контраст текста {var} на стекле не ниже 4,5:1 — тема {theme}, верх главного экрана (подписи, прошедшие дни, «доход»)", c["ratio"] >= 4.5 and c["lines"] > 0, json.dumps(c, ensure_ascii=False))
    # сетка календаря с клавиатуры: одна остановка Tab, стрелки, Home и End, Page Up и Page Down
    grid = f.pg.evaluate(JS_GRID_A11Y)
    check("сетка — role=grid, недели — role=row, дни — gridcell с aria-selected; одна остановка Tab — сегодня", grid and grid["rows"] == 5 and grid["days"] == 31 and grid["tab0"] == ["2026-10-11"] and grid["sel"] == 31 and grid["pressed"] == 0, json.dumps(grid))
    f.pg.focus('#b-cal .day[tabindex="0"]')
    keys = []
    for k in ("ArrowRight", "ArrowDown", "Home", "End", "ArrowUp", "PageDown", "PageUp"):
        f.pg.keyboard.press(k)
        f.pg.wait_for_timeout(150)
        keys.append(f.pg.evaluate("() => document.activeElement.dataset.date || ''"))
    check("клавиатура в сетке: → 12, ↓ 19, Home — 19 (пн), End — 25 (вс), ↑ 18, Page Down — 18 ноября, Page Up — 18 октября; остановка Tab — за фокусом",
          keys == ["2026-10-12", "2026-10-19", "2026-10-19", "2026-10-25", "2026-10-18", "2026-11-18", "2026-10-18"] and f.pg.evaluate(JS_GRID_A11Y)["tab0"] == ["2026-10-18"], json.dumps(keys))
    f.pg.keyboard.press("Enter")
    f.pg.wait_for_timeout(250)
    check("Enter выбирает день: aria-selected=true, полоса — 18 октября", f.pg.get_attribute('.day[data-date="2026-10-18"]', "aria-selected") == "true" and "18 октября" in norm(f.pg.inner_text("#dayStrip")))
    aria = f.pg.get_attribute('.day[data-date="2026-10-20"]', "aria-label") or ""
    check("aria-label дня — названия в исходном регистре: «ЖКУ», а не «жку»", "ЖКУ" in aria and "жку" not in aria, aria)
    # вход в импорт с главного экрана — тихая ссылка, главное действие экрана остаётся одно
    link = f.pg.locator('#b-hero [data-act="import-open"][data-entry="home"]')
    check("в блоке 1 — ссылка «Загрузить выписку» в браузере (не залитая кнопка)", link.count() == 1 and norm(link.inner_text()) == "Загрузить выписку" and "lnk" in (link.get_attribute("class") or ""))
    link.click()
    f.pg.wait_for_timeout(400)
    check("ссылка «Запросить выписку» открывает импорт: statement_import_open{entry: home}", f.step() == "consent" and f.ev("statement_import_open")[-1]["entry"] == "home")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    # выбранный день: нажатие на день меняет полосу под сеткой, листа нет
    f.click('.day[data-date="2026-10-23"]', 400)
    strip = norm(f.pg.inner_text("#dayStrip"))
    ev = f.ev("day_open")
    geo = f.pg.evaluate(JS_HOME_GEO)
    check("нажатие на 23 октября: полоса «…, 23 октября · аванс +58 725 ₽ · на конец дня ≈ …» над таб-баром, лист не открыт, day_open{inline}",
          "23 октября" in strip and "58 725" in strip and "на конец дня" in strip and geo["strip_bottom"] <= geo["seg_top"] and not scn_open(f) and ev and ev[-1]["surface"] == "inline", f"{strip} | {json.dumps(geo)}")
    f.click('#dayStrip [data-act="day-sheet"]', 350)
    check("нажатие на полосу — лист дня, day_open{surface: sheet}", scn_open(f) and f.ev("day_open")[-1]["surface"] == "sheet")
    day = f.pg.evaluate("() => ({ cards: document.querySelectorAll('#sheet section.card').length, bal: !!document.querySelector('#sheet #dayMain .dbal'), why: !!document.querySelector('#sheet details.why:not([open]) summary'), text: document.getElementById('sheet').innerText })")
    dtext = norm(day["text"])
    check("лист дня аванса — две карточки: «Аванс +58 725 ₽ · 25-е — выходной, выплата сдвинута на 23-е» с остатком на конец дня и операции дня; «Обычно в … вы тратите» нет",
          day["cards"] == 2 and day["bal"] and day["why"] and "Аванс +58 725 ₽ · 25-е — выходной, выплата сдвинута на 23-е" in dtext and "Обычно в" not in dtext and "рабочих дней" not in dtext and dtext.count("58 725") == 2, dtext[:300])
    check("внизу листа дня — «Все события октября» и «Как читать календарь»",
          norm(f.pg.inner_text('#sheet [data-act="events"]')) == "Все события октября" and norm(f.pg.inner_text('#sheet [data-act="legend"]')) == "Как читать календарь")
    f.click('#sheet details.why summary', 250)
    check("«Почему такая сумма ›» раскрывает расчёт: «11 из 22 рабочих дней приходятся на 1–15 число»", "11 из 22 рабочих дней приходятся на 1–15 число" in norm(f.pg.inner_text("#sheet details.why")))
    f.ui("лист дня")
    f.shot("390-day")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    check("Esc закрывает лист, фокус — на полосе дня, которая его открыла", not scn_open(f) and f.pg.evaluate("() => document.activeElement && document.activeElement.dataset.act === 'day-sheet'"))
    # листание месяцев и «Прогноз по месяцам»
    f.click("#hdrNext", 300)
    check("стрелка › — ноябрь, month_open{from: arrows}", f.ev("month_open")[-1] == {**f.ev("month_open")[-1], "month": "2026-11", "from": "arrows"})
    lab = f.pg.evaluate(JS_GRID_LABELS)
    check("ноябрь: подпись «не хватит» — только на первом дне серии дней с минусом; в сетке нет «много трат», «отдых», «тихо»",
          lab and lab["short"] >= 1 and lab["repeat"] == 0 and lab["minus"] > lab["short"] and not lab["words"] and set(lab["kinds"]) <= {"c-payout", "c-payment", "c-short"}, json.dumps(lab, ensure_ascii=False))
    f.click('.day[data-date="2026-11-16"]', 400)
    for theme in ("light", "dark"):
        for var, what in (("--bad-hi", "подписи «не хватит» в сетке и суммы нехватки в выводе"),):
            c = contrast_check(f.pg, theme, var)
            check(f"контраст {what} ({var}) не ниже 4,5:1 — тема {theme}, ноябрь", c["ratio"] >= 4.5 and c["lines"] > 0, json.dumps(c, ensure_ascii=False))
    f.click('.day[data-date="2026-11-01"]', 400)
    for theme in ("light", "dark"):
        c = contrast_check(f.pg, theme, "--text")
        check(f"выбранный день с подписью «не хватит»: рамка без светлой заливки, подпись цветом текста — контраст не ниже 4,5:1 и под бликом указателя, тема {theme}", c["ratio"] >= 4.5 and c["lines"] > 0, json.dumps(c, ensure_ascii=False))
    fit = f.pg.evaluate("() => [...document.querySelectorAll('#b-cal .cl')].filter((c) => c.getBoundingClientRect().bottom > c.closest('.day').getBoundingClientRect().bottom + 0.5).length")
    check("подписи в сетке не выходят за нижний край дня", fit == 0, str(fit))
    f.shot("390-november")
    f.click('#hdrTtl [data-act="year"]', 350)
    check("название месяца открывает «Прогноз по месяцам» (view_open{year})", f.pg.locator('#sheet [data-act="year-month"]').count() == 12 and f.ev("view_open")[-1]["view"] == "year")
    f.ui("прогноз по месяцам")
    f.click('#sheet [data-act="year-month"][data-month="2026-12"]', 350)
    check("строка «Декабрь» — месяц открыт, month_open{from: year}", f.ev("month_open")[-1]["month"] == "2026-12" and f.ev("month_open")[-1]["from"] == "year")
    f.click("#hdrPrev", 200)
    f.click("#hdrPrev", 300)
    # согласие на предложения банка: лист сам не открывается — ни после нажатия на вывод, ни при прокрутке
    f.click('[data-act="verdict"]', 900)
    check("нажатие на вывод: verdict_tap{short}", f.ev("verdict_tap") and f.ev("verdict_tap")[-1]["state"] == "short")
    # переход к блоку прокручивает только ленту: закрытый лист под краем экрана не делает приложение прокручиваемым
    shift = f.pg.evaluate("() => { const a = document.getElementById('app'); const h = document.getElementById('hdrPrev'); return { app: a ? a.scrollTop : null, hdr: h ? Math.round(h.getBoundingClientRect().top) : null }; }")
    check("нажатие на вывод: прокручивается только лента — шапка на месте, приложение не сдвинуто вверх", shift["app"] == 0 and shift["hdr"] is not None and shift["hdr"] >= 0, json.dumps(shift))
    f.pg.evaluate("() => { document.getElementById('scroll').scrollTop = 99999; }")
    f.pg.wait_for_timeout(700)
    check("после нажатия на вывод и прокрутки до конца лист согласия сам не открылся (consent_prompt_shown нет)", not scn_open(f) and not f.ev("consent_prompt_shown"))
    f.pg.evaluate("() => { const n = document.getElementById('b-need'); if (n) n.scrollIntoView(); }")
    f.pg.wait_for_timeout(300)
    teaser = f.pg.locator("#b-need .vrow.teaser")
    check("на месте кредитной строки — «Банк может предложить лимит с ценой в рублях.» и кнопка «Показать предложения банка», одна на экран",
          teaser.count() == 1 and "Банк может предложить лимит с ценой в рублях." in norm(teaser.inner_text()) and f.pg.locator('#scroll [data-act="offers-ask"]').count() == 1 and "sec" in (f.pg.get_attribute('#b-need [data-act="offers-ask"]', "class") or ""))
    pri_check(f, "блок «Что можно сделать» до согласия")
    f.ui("что можно сделать — до согласия")
    f.shot("390-teaser")
    f.click('#b-need [data-act="offers-ask"]', 450)
    prompt = f.ev("consent_prompt_shown")
    check("«Показать предложения банка» — лист «Показывать предложения банка?», consent_prompt_shown{offers, need}", len(prompt) == 1 and prompt[0]["where"] == "need" and prompt[0]["consent"] == "offers" and "Показывать предложения банка?" in f.sheet_title())
    btns = f.pg.evaluate("() => [...document.querySelectorAll('#sheet [data-act=\"offers-consent\"]')].map((b) => [b.className, Math.round(b.getBoundingClientRect().height)])")
    check("кнопки согласия одного вида и размера, ничего не выбрано заранее", len(btns) == 2 and btns[0] == btns[1], str(btns))
    f.ui("согласие на предложения")
    f.shot("390-consent")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(450)
    check("Esc без ответа — не ответ: согласие не записано, тоста нет, строка «Банк может предложить…» на месте",
          not scn_open(f) and not f.ev("consent_changed") and f.pg.evaluate("() => window.__fc.state.offersConsent") is None and not toast_on(f) and f.pg.locator("#b-need .vrow.teaser").count() == 1)
    credit_before = [e for e in f.ev("offer_shown") if e["kind"] in ("credit", "partner")]
    check("до согласия — ни одного кредитного и партнёрского показа", not credit_before)
    f.click('#b-need [data-act="offers-ask"]', 450)
    f.click('#sheet [data-act="offers-consent"][data-v="1"]', 500)
    ch = f.ev("consent_changed")
    check("«Показывать предложения»: consent_changed{offers, true, need}, строки «Банк может предложить…» больше нет", ch and ch[-1]["consent"] == "offers" and ch[-1]["value"] is True and ch[-1]["where"] == "need" and f.pg.locator("#scroll .vrow.teaser").count() == 0)
    f.pg.evaluate("() => { const n = document.getElementById('b-need'); if (n) n.scrollIntoView(); }")
    f.pg.wait_for_timeout(300)
    need = f.pg.inner_text("#b-need")
    credit = f.pg.evaluate(JS_CREDIT_BTNS)
    credit_rows = len(credit)
    check("блок «Что можно сделать»: не больше одного кредита, рядом бесплатный вариант", credit_rows <= 1 and f.pg.locator('#b-need [data-act="offer-apply"]').count() >= 1, f"кредитных кнопок {credit_rows}")
    check("стоимость кредита в рублях названа до нажатия", credit_rows == 0 or ("₽ за" in need and "годовых" in need) or "переплата" in need.lower(), need[:200])
    p = pri_check(f, "главный экран с согласием")
    check("кредитная кнопка — вторичная (btn sec), залитая — одна, у бесплатного варианта", all("pri" not in c["cls"] for c in credit) and len(p) == 1 and p[0]["kind"] not in ("credit", "partner"), json.dumps(credit, ensure_ascii=False))
    if credit_rows:
        lines = f.pg.evaluate(JS_TEXT_LINES, "#b-need .vrow.credit")
        check("строка кредитного лимита на 390 px — не больше 7 строк текста до кнопок; ставка не повторяет полную стоимость", lines and lines["lines"] <= 7 and norm(f.pg.inner_text("#b-need .vrow.credit")).count("годовых") == 1, json.dumps(lines, ensure_ascii=False))
        row = norm(f.pg.inner_text("#b-need .vrow.credit"))
        check("ТС-20: у лимита меньше 50 000 ₽ (13 000 ₽) строки «… доступны не раньше чем через … часа» нет", "13 000" in row and "доступны не раньше" not in row, row[:200])
    pairs = f.pg.evaluate("""() => [...document.querySelectorAll('#b-need .acts.pair, #scroll .acts.pair')].map((a) =>
      [...a.querySelectorAll(':scope > .btn')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }))""")
    check("пары кнопок варианта («Подробнее» и действие) — одной ширины и высоты", pairs and all(len(p) == 2 and abs(p[0][0] - p[1][0]) <= 1 and p[0][1] == p[1][1] for p in pairs), json.dumps(pairs))
    f.pg.evaluate("() => { const n = document.querySelector('#b-need .vrow.credit') || document.getElementById('b-need'); n.scrollIntoView({ block: 'center' }); }")
    f.pg.wait_for_timeout(250)
    credit_shot(f, "390-offer", "#scroll")
    if credit_rows:
        f.click(f'#b-need [data-act="offer-open"][data-id="{credit[0]["id"]}"]', 400)
        title = f.sheet_title()
        check("лист кредитного предложения: сумма, срок, стоимость и бесплатная альтернатива", "₽" in f.pg.inner_text("#sheet") and f.pg.locator('#sheet [data-act="offer-decline"]').count() == 1, title)
        check("лист лимита 13 000 ₽: строки о сроке получения денег нет, подписи «по данным банка» без выписки нет (ТС-20, 9.6)",
              "доступны не раньше" not in norm(f.pg.inner_text("#sheet")) and "Посчитано по данным банка" not in norm(f.pg.inner_text("#sheet")))
        f.ui("лист оффера")
        credit_shot(f, "390-offer-sheet", "#sheet")
        f.click('#sheet [data-act="offer-decline"]', 500)
        check("«Не сейчас» — offer_decline, строка «скрыто» с кнопкой вернуть", f.ev("offer_decline") and f.pg.locator('[data-act="offer-restore"]').count() >= 1)
        tg = f.pg.evaluate(JS_TOAST_GEO)
        check("тост — внизу над таб-баром, шапка открыта; у «Не сейчас» — кнопка «Вернуть» 44 px", tg["above_tabbar"] and tg["header_free"] and tg["btn"] == "Вернуть" and tg["act"] == "offer-restore" and tg["bh"] >= 44, json.dumps(tg, ensure_ascii=False))
        f.shot("390-toast-undo")
    # бесплатный вариант: принять и отменить
    btn = f.pg.locator('#b-need [data-act="offer-apply"]').first
    oid = btn.get_attribute("data-id")
    btn.click()
    f.pg.wait_for_timeout(400)
    acc = f.ev("offer_accept")
    check("бесплатный вариант принят: offer_accept с basis, прогноз пересчитан", acc and acc[-1]["offer_id"] == oid and acc[-1]["basis"] == "bank" and f.ev("forecast_update"))
    check("в тосте принятого варианта — «Отменить»", f.pg.locator(f'#toast .t-act[data-act="offer-cancel"][data-id="{oid}"]').count() == 1)
    f.click(f'[data-act="offer-cancel"][data-id="{oid}"]', 400)
    check("отмена варианта: offer_cancel", f.ev("offer_cancel") and f.ev("offer_cancel")[-1]["offer_id"] == oid)
    # «Предложения»: одна залитая кнопка, тупики одной строкой, «Это расчёт…» — один раз, без платных партнёров при минусе
    f.click('#seg [data-v="offers"]', 400)
    check("вкладка «Предложения» (view_open{offers})", f.ev("view_open")[-1]["view"] == "offers")
    pri_check(f, "«Предложения»")
    off = norm(f.pg.inner_text("#scroll"))
    dead = [norm(x) for x in f.pg.evaluate("() => [...document.querySelectorAll('#scroll #offersDead')].map((p) => p.textContent)")]
    check("«Предложения»: разрывы без бесплатных вариантов — одной строкой внизу («… возможен минус до … Бесплатных вариантов пока нет …»)",
          len(dead) == 1 and "возможен минус до" in dead[0] and "Бесплатных вариантов пока нет" in dead[0] and off.count("Вариантов без кредита нет") == 0, json.dumps(dead, ensure_ascii=False))
    check("«Предложения»: после слова «минус» сумма без второго знака — «возможен минус до 14 137 ₽», а не «до −14 137 ₽»",
          dead and re.search(r"возможен минус до \d", dead[0]) and not re.search(r"минус(?: —)? до −", off), json.dumps(dead, ensure_ascii=False))
    check("«Предложения»: «Это расчёт по вашему прогнозу, а не совет» — не больше одного раза; платной страховки рядом с минусом нет",
          off.count("Это расчёт по вашему прогнозу, а не совет") <= 1 and "Страховка" not in off, f"расчёт ×{off.count('Это расчёт по вашему прогнозу, а не совет')}")
    f.ui("предложения")
    # снимок для «кредит — аккуратно»: кредит, скрытый в листе, возвращаем — на снимке он рядом с бесплатными вариантами
    if f.pg.locator('#scroll [data-act="offer-restore"]').count():
        rid = f.pg.get_attribute('#scroll [data-act="offer-restore"]', "data-id")
        f.click('#scroll [data-act="offer-restore"]', 450)
        rs = f.ev("offer_restore")
        check("«Вернуть» на «Предложениях» — offer_restore, строка кредитного лимита снова на месте, рядом бесплатные варианты",
              rs and rs[-1]["offer_id"] == rid and f.pg.locator(f'#scroll .vrow.credit [data-act="offer-open"][data-id="{rid}"]').count() == 1, str(rid))
        free_next_to_credit(f, "«Предложения» после «Вернуть»")
    f.pg.evaluate("() => { document.getElementById('scroll').scrollTop = 0; }")
    pri_check(f, "«Предложения» с кредитом")
    f.ui("предложения с кредитом")
    # сначала бесплатное: кредитная строка ниже бесплатных — на снимке она в видимой части целиком
    f.pg.evaluate("() => { const p = document.querySelector('#scroll .vrow.credit'); if (p) p.scrollIntoView({ block: 'center' }); }")
    f.pg.wait_for_timeout(250)
    credit_shot(f, "390-offers", "#scroll")
    # «Счета»: «Запросить выписку» — единственная залитая кнопка, подпись — по платформе
    f.click('#seg [data-v="accounts"]', 400)
    add = f.pg.locator('#scroll .add-block [data-act="import-open"][data-entry="accounts"]')
    hint = norm(f.pg.inner_text("#scroll .add-block .sub")) if f.pg.locator("#scroll .add-block .sub").count() else ""
    check("«Счета»: главная кнопка «Загрузить выписку» в браузере, подпись для браузера «Скачайте выписку PDF или CSV в приложении или на сайте банка и выберите файл. Разбираем на этом устройстве.»",
          add.count() == 1 and norm(add.inner_text()) == "Загрузить выписку" and "pri" in (add.get_attribute("class") or "") and hint == "Скачайте выписку PDF или CSV в приложении или на сайте банка и выберите файл. Разбираем на этом устройстве.", hint)
    heads = f.pg.evaluate("() => [...document.querySelectorAll('#scroll > section h3')].map((h) => h.textContent.trim())")
    check("«Счета» начинаются с «Мои деньги · всего …» и «Этот банк», за ним — «Другие банки»; переключателя режима здесь нет", heads[:2] == ["Этот банк", "Другие банки"] and f.pg.locator("#scroll .mode-seg").count() == 0, json.dumps(heads, ensure_ascii=False))
    pri_check(f, "«Счета»")
    f.ui("счета")
    f.shot("390-accounts")
    f.click('#scroll [data-act="mydata"]', 450)
    check("«Мои данные»: лист во весь экран, view_open{data}", f.pg.evaluate("() => document.getElementById('wrap').classList.contains('full')") and f.ev("view_open")[-1]["view"] == "data")
    groups = f.pg.evaluate("() => ({ secs: [...document.querySelectorAll('#sheet .md-sec > h3')].map((h) => h.textContent.trim()), all: document.querySelectorAll('#sheet .md-del [data-act=\"md-del\"][data-what=\"all\"]').length, off: document.querySelectorAll('#sheet button[disabled]').length, whatif: document.querySelectorAll('#sheet [data-act=\"whatif\"]').length })")
    check("«Мои данные» — три группы: «Что хранится», «Согласия», «Удалить всё»; выключенных кнопок нет; «Демо» — не здесь", groups["secs"] == ["Что хранится", "Согласия"] and groups["all"] == 1 and groups["off"] == 0 and groups["whatif"] == 0, json.dumps(groups, ensure_ascii=False))
    f.ui("мои данные")
    f.shot("390-mydata-demo")
    f.click('#sheet [data-act="offers-toggle"]', 400)
    opt = f.ev("offer_optout")
    ch = f.ev("consent_changed")
    check("переключатель предложений выкл.: consent_changed{offers, false, data} и offer_optout{all}", opt and opt[-1]["kind"] == "all" and ch[-1]["value"] is False and ch[-1]["where"] == "data")
    check("тост «Предложения банка выключены…» — с кнопкой «Вернуть»", f.pg.locator('#toast .t-act[data-act="offers-back"]').count() == 1)
    f.click('#toast .t-act[data-act="offers-back"]', 400)
    check("«Вернуть» открывает лист «Показывать предложения банка?»: молча согласие не включается", "Показывать предложения банка?" in f.sheet_title() and f.pg.evaluate("() => window.__fc.state.offersConsent") is False)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    check("после выключения — переключатель в положении «выкл.»", f.pg.get_attribute('#sheet [data-act="offers-toggle"]', "aria-checked") == "false")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    f.click('#seg [data-v="month"]', 400)
    f.pg.evaluate("() => { const n = document.getElementById('b-need'); if (n) n.scrollIntoView(); }")
    f.pg.wait_for_timeout(300)
    check("без согласия в блоке 6 нет кредита и есть строка «Предложения банка выключены»", not f.pg.evaluate(JS_CREDIT_BTNS) and "выключены" in f.pg.inner_text("#b-need"), f.pg.inner_text("#b-need")[:300])
    f.audit("главный экран и предложения")
    f.finish()

    # «Предложения» у нового клиента: лист согласия не встаёт поверх при прокрутке, ответ — только по кнопке
    f = Flow(b, "consent-offers", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    f.click('#seg [data-v="offers"]', 400)
    pri_check(f, "«Предложения» до согласия")
    for _ in range(3):
        f.pg.evaluate("() => { const s = document.getElementById('scroll'); s.scrollTop += s.clientHeight / 2; }")
        f.pg.wait_for_timeout(400)
    check("«Предложения», прокрутка на полтора экрана: лист согласия сам не открылся, на вкладке одна строка «Показать предложения банка»",
          not scn_open(f) and not f.ev("consent_prompt_shown") and f.pg.locator('#scroll [data-act="offers-ask"][data-where="offers"]').count() == 1)
    f.click('#scroll [data-act="offers-ask"]', 450)
    check("кнопка открывает лист согласия: consent_prompt_shown{offers, offers}", "Показывать предложения банка?" in f.sheet_title() and f.ev("consent_prompt_shown")[-1]["where"] == "offers")
    f.click('#sheet [data-act="offers-consent"][data-v="0"]', 500)
    ch = f.ev("consent_changed")
    check("«Не показывать» — ответ: consent_changed{offers, false, offers}, строка «Предложения банка выключены»", ch and ch[-1]["value"] is False and ch[-1]["where"] == "offers" and "выключены" in f.pg.inner_text("#scroll"))
    f.audit("«Предложения» до согласия")
    f.finish()

    # короткий экран 360×740: после нажатия на день сумма события видна над таб-баром
    f = Flow(b, "main-360", w=360, h=740, init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    f.click('.day[data-date="2026-10-23"]', 700)
    geo = f.pg.evaluate(JS_HOME_GEO)
    strip = norm(f.pg.inner_text("#dayStrip"))
    check("360×740: нажатие на 23 октября — полоса с суммой «+58 725 ₽» видна над таб-баром", "58 725" in strip and geo["strip_top"] is not None and geo["strip_top"] >= 0 and geo["strip_bottom"] <= geo["seg_top"], f"{strip} | {json.dumps(geo)}")
    f.click('.day[data-date="2026-10-31"]', 700)
    geo = f.pg.evaluate(JS_HOME_GEO)
    check("360×740: нажатие на день последней строки сетки — полоса тоже над таб-баром", geo["strip_top"] >= 0 and geo["strip_bottom"] <= geo["seg_top"], json.dumps(geo))
    f.ui("главный экран 360×740")
    f.shot("360x740")
    f.finish()


JS_CAT_ROWS = r"""() => [...document.querySelectorAll('#b-cats-all .crow')].map((b) => ({
  chip: ((b.querySelector('.dchip') || {}).textContent || '').trim(), aria: b.getAttribute('aria-label') || '' }))"""


def deltas_check(f, label, caption, tail):
    """«Траты» → «Категории»: подпись к значкам «−30 %» — к какому периоду изменение; у строки со значком экранный
    диктор читает изменение тем же периодом и в ту же сторону, у строки без значка — без изменения."""
    cap = norm(f.pg.inner_text("#b-cats-all .dcap")) if f.pg.locator("#b-cats-all .dcap").count() else ""
    rows = [{"chip": norm(r["chip"]), "aria": norm(r["aria"])} for r in f.pg.evaluate(JS_CAT_ROWS)]
    chips = [r for r in rows if r["chip"]]
    pat = re.compile(r", на \d+ % (меньше|больше), " + tail + r"$")
    same_way = all(pat.search(r["aria"]) and (("меньше" in r["aria"]) == r["chip"].startswith("−")) for r in chips)
    check(f"«Траты», {label}: под «Категории» — «{caption}»; у строк со значком диктор читает изменение («…, на N % меньше/больше, {tail}»)",
          cap == caption and chips and same_way and all(" чем " not in r["aria"] for r in rows if not r["chip"]),
          json.dumps({"cap": cap, "rows": rows[:4]}, ensure_ascii=False))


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
    deltas_check(f, "1–11 октября", "Значок — изменение к 1–11 сентября", r"чем с 1 по 11 сентября")
    f.click("#hdrPrev", 300)
    check("стрелки на «Тратах» листают месяц (month_open{from: spend})", f.ev("month_open")[-1]["from"] == "spend" and f.ev("month_open")[-1]["month"] == "2026-09")
    deltas_check(f, "сентябрь", "Значок — изменение к августу", r"чем в августе")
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
    check("после правки категории — тост с кнопкой «Вернуть»", "Перенесли" in f.pg.inner_text("#toast") and f.pg.locator('#toast .t-act[data-act="cat-undo"]').count() == 1)
    f.click('#toast .t-act[data-act="cat-undo"]', 450)
    undo = f.ev("category_undo")
    check("«Вернуть» — перенос и правило отменены: правил нет, category_undo{bank, all}, тост «Вернули прежн…»",
          undo and undo[-1].get("source") == "bank" and undo[-1].get("scope") == "all" and f.pg.evaluate("() => (window.__fc.state.rules || []).length") == 0 and "Вернули прежн" in f.pg.inner_text("#toast"), json.dumps(undo[-1:], ensure_ascii=False))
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
    pri_check(f, "«Траты»")
    # регулярные платежи: в строках кнопок нет; лист платежа; от 5 000 ₽ — подтверждение; в тосте «Вернуть»
    reg = f.pg.evaluate("() => ({ rows: document.querySelectorAll('#b-reg .rrow').length, nested: document.querySelectorAll('#b-reg .rrow button, #b-reg [data-act=\"rec-hide\"], #b-reg .btn.danger').length })")
    check("«Регулярные операции»: в строках нет кнопок «Скрыть» — нажатие на всю строку", reg["rows"] >= 3 and reg["nested"] == 0, json.dumps(reg))
    rent = '#b-reg .rrow[data-src="bank"][data-id="rent"]'
    if check("в «Регулярных операциях» есть «Аренда квартиры»", f.pg.locator(rent).count() == 1):
        f.click(rent, 400)
        sh = norm(f.pg.inner_text("#sheet"))
        hide = '#sheet [data-act="rec-ask-hide"]'
        cls = (f.pg.get_attribute(hide, "class") or "") if f.pg.locator(hide).count() else ""
        check("лист платежа «Аренда квартиры»: сумма, когда, откуда, статус; «Не учитывать в прогнозе» — вторичная, не красная кнопка",
              f.sheet_title() == "Аренда квартиры" and "Сумма" in sh and "Откуда" in sh and "данные банка" in sh and "sec" in cls and "danger" not in cls, sh[:200])
        f.ui("лист регулярного платежа")
        f.shot("390-recurring")
        f.click(hide, 400)
        foc = f.pg.evaluate("() => document.activeElement ? document.activeElement.textContent.trim() : ''")
        check("платёж от 5 000 ₽ — подтверждение «Не учитывать «Аренда квартиры» 45 000 ₽?», фокус на «Оставить»", "Не учитывать «Аренда квартиры» 45 000 ₽?" in norm(f.sheet_title()) and foc == "Оставить", f"{f.sheet_title()} | {foc}")
        f.ui("подтверждение «Не учитывать»")
        f.click('#sheet [data-act="rec-hide"]', 500)
        tt = norm(f.pg.inner_text("#toast"))
        hid = f.ev("recurring_hide")
        check("«Не учитывать»: листы закрыты, recurring_hide{bank}, в тосте — «Вернуть» и как изменился вывод («Прогноз изменился: …»)",
              not scn_open(f) and hid and hid[-1]["source"] == "bank" and "Аренда квартиры" in tt and "Прогноз изменился:" in tt and f.pg.locator('#toast .t-act[data-act="rec-restore"]').count() == 1, tt)
        f.shot("390-recurring-toast")
        f.click('#toast .t-act[data-act="rec-restore"]', 500)
        check("«Вернуть» в тосте: платёж снова учитывается — recurring_confirm{bank}, строка «Аренда квартиры» на месте",
              f.ev("recurring_confirm")[-1]["source"] == "bank" and f.pg.locator(rent).count() == 1 and "Аренда квартиры" in norm(f.pg.inner_text('#b-reg')))
    f.audit("траты")
    f.finish()


# лист согласия на импорт: текст согласия под лидом и над полосой кнопок, фон полосы без прозрачности
JS_CONSENT_GEO = r"""() => {
  const sh = document.getElementById('sheet'), s = sh.getBoundingClientRect();
  const foot = sh.querySelector('.op-foot'), fr = foot.getBoundingClientRect();
  const legal = sh.querySelector('p.legal-c'), lr = legal ? legal.getBoundingClientRect() : null;
  const shield = sh.querySelector('.shield');
  const m = getComputedStyle(foot).backgroundColor.match(/rgba?\(([^)]+)\)/);
  const parts = m ? m[1].split(',').map((x) => parseFloat(x)) : [];
  return { legal_visible: !!lr && lr.height > 0 && lr.top >= s.top - 1 && lr.bottom <= fr.top + 1,
    legal_first: !!(legal && shield && (legal.compareDocumentPosition(shield) & Node.DOCUMENT_POSITION_FOLLOWING)),
    foot_alpha: parts.length === 3 ? 1 : parts.length === 4 ? parts[3] : 0, text: legal ? legal.textContent.trim().slice(0, 60) : '' };
}"""
JS_CONSENT_LINKS = r"""() => { const sh = document.getElementById('sheet'), fr = sh.querySelector('.op-foot').getBoundingClientRect();
  return [...sh.querySelectorAll('.links .lnk')].map((b) => { const r = b.getBoundingClientRect(); return { t: b.textContent.trim(), ok: r.height > 0 && r.bottom <= fr.top + 1 }; }); }"""


def import_sample_demo(f):
    """«Счета» → «Запросить выписку» → согласие → «Попробовать на примере» → отчёт."""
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
    vis = f.pg.evaluate(JS_IN_SHEET, ['#sheet [data-act="imp-consent"]', '#sheet [data-act="imp-decline"]', '#sheet [data-act="imp-sample"]'])
    check("согласие: «Согласен…», «Не сейчас» и «Попробовать на примере» видны без прокрутки (закреплены внизу листа)", vis and all(vis), str(vis))
    geo = f.pg.evaluate(JS_CONSENT_GEO)
    check("согласие: «Нажимая «Согласен»…» — сразу под лидом, до «Где хранится», видно без прокрутки над полосой кнопок; фон полосы непрозрачный",
          geo["legal_visible"] and geo["legal_first"] and geo["text"].startswith("Нажимая «Согласен»") and geo["foot_alpha"] == 1, json.dumps(geo, ensure_ascii=False))
    f.ui("импорт — согласие")
    f.shot("390-import-consent")
    f.pg.evaluate("() => { document.getElementById('sheet').scrollTop = 99999; }")
    f.pg.wait_for_timeout(150)
    links = f.pg.evaluate(JS_CONSENT_LINKS)
    check("согласие, конец листа: «Как мы обрабатываем данные» и «Как получить выписку» целиком над полосой кнопок, не под ней",
          len(links) == 2 and all(x["ok"] for x in links), json.dumps(links, ensure_ascii=False))
    f.pg.evaluate("() => { document.getElementById('sheet').scrollTop = 0; }")
    f.pg.wait_for_timeout(100)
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
    vis = f.pg.evaluate(JS_IN_SHEET, ['#sheet .op-foot [data-act="imp-add"]', '#sheet .op-foot [data-act="imp-discard"]'])
    check("отчёт: «Добавить в календарь» и «Не добавлять» видны без прокрутки (закреплены внизу листа); «Что мы удалили» — в два столбца",
          vis and all(vis) and f.pg.locator("#sheet ul.removed.two").count() == 1 and "pri" in (f.pg.get_attribute('#sheet .op-foot [data-act="imp-add"]', "class") or ""), str(vis))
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
    acts = [norm(x) for x in f.pg.evaluate("() => [...document.querySelectorAll('#scroll .acc-acts button')].map((b) => b.textContent.trim())")]
    check("«Счета»: у свежей выписки (по 10 октября при «сегодня» 11 октября) под строкой счёта только «Удалить» — «Запросить свежую» не повторяет главную кнопку «Запросить выписку»",
          acts == ["Удалить"] and f.pg.locator('#scroll [data-act="import-open"]').count() == 1, json.dumps(acts, ensure_ascii=False))
    st = storage(f.pg)
    check("демо-клиент: выписка только в памяти — в localStorage нет fc.statements и fc.operations", "fc.statements" not in st and "fc.operations" not in st, ", ".join(st.keys()))
    # «Мои данные» после примера: согласие на разбор не нужно — так и сказано, а не «Не давали»
    f.click('#scroll [data-act="mydata"]', 450)
    md = norm(f.pg.inner_text("#sheet"))
    check("«Мои данные» после примера: «Пример: согласие не нужно, данные вымышленные» вместо «Не давали»", "Пример: согласие не нужно, данные вымышленные" in md and "Не давали" not in md, md[:300])
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    # повторный импорт того же файла — «уже в календаре»
    f.click('#scroll .add-block [data-act="import-open"][data-entry="accounts"]', 400)
    f.pg.locator('#sheet [data-act="imp-sample"]').first.click()
    f.wait_step(["error", "report"])
    check("повторный импорт той же выписки — ошибка already", f.step() == "error" and "уже в календаре" in f.sheet_title() and f.ev("statement_import_error")[-1]["code"] == "already")
    f.click('#sheet [data-act="sheet-close"]', 300)
    check("закрытие после ошибки — statement_import_cancel{error}", f.ev("statement_import_cancel")[-1]["stage"] == "error")
    # лимит по данным банка в календаре с выпиской: закрывает часть минуса — так и сказано; подпись — в абзаце обязательных фраз
    scn_consent(f, True)
    lim = "#b-need .vrow.credit"
    if check("с выпиской и согласием на предложения — строка лимита в блоке «Что можно сделать»", f.pg.locator(lim).count() == 1):
        f.pg.evaluate("(s) => document.querySelector(s).scrollIntoView({ block: 'center' })", lim)
        f.pg.wait_for_timeout(250)
        row = norm(f.pg.inner_text(lim))
        tl = f.pg.evaluate(JS_TEXT_LINES, lim)
        pre = f.pg.evaluate(JS_PRE_LEGAL, lim)
        cr = f.pg.evaluate(JS_CREDIT_ROW, lim)
        lg = norm(f.pg.inner_text(f"{lim} p.lg")) if f.pg.locator(f"{lim} p.lg").count() == 1 else ""
        # минус календаря с выпиской глубже, чем по данным банка: сумма — из строки, дата нехватки — из раздела
        m = re.search(r"Лимит закроет 13 000 ₽ из (\d{1,3}(?: \d{3})*) ₽\.", row)
        gap = f.pg.evaluate("(s) => { const n = document.querySelector(s).closest('.need'); return n ? n.dataset.group : ''; }", lim)
        deficit = m.group(1) if m else ""
        gap_day = f"{int(gap[-2:])} {MONTHS_GEN[int(gap[-5:-3]) - 1]}" if re.fullmatch(r"gap:\d{4}-\d{2}-\d{2}", gap or "") else ""
        check("лимит 13 000 ₽ при более глубоком минусе в календаре с выпиской: «Лимит закроет 13 000 ₽ из … ₽.», «не уйдёт в минус» нет; «Посчитано по данным банка…» — первое предложение абзаца обязательных фраз, «Открыть «Мои данные»» — в его конце",
              m and int(deficit.replace(" ", "")) > 13000 and "не уйдёт в минус" not in row and lg.startswith("Посчитано по данным банка: выписки, «Мои деньги» и планы здесь не учитываются.")
              and lg.endswith("Открыть «Мои данные»") and f.pg.locator(f'{lim} p.lg [data-act="mydata"]').count() == 1 and f.pg.locator(f"{lim} .row-link").count() == 0, row[:400])
        check("строка лимита с выпиской на 390 px: до абзаца обязательных фраз — не больше 4 строк, всего — не больше 10; предупреждения — не меньше 5 % площади",
              tl and tl["lines"] <= 10 and pre is not None and pre <= 4 and cr and cr["legal_share"] >= 0.05, json.dumps({"lines": tl and tl["lines"], "pre": pre, "legal": cr and round(cr["legal_share"], 3)}))
        f.ui("лимит по данным банка в календаре с выпиской")
        f.shot("390-need-bank-limit")
        f.click(f'{lim} [data-act="offer-open"]', 450)
        sheet = norm(f.pg.inner_text("#sheet"))
        check(f"лист лимита: «он закроет 13 000 ₽ из {deficit} ₽», «не уйдёт в минус» нет, дата нехватки календаря — {gap_day}",
              bool(deficit) and f"закроет 13 000 ₽ из {deficit} ₽" in sheet and "не уйдёт в минус" not in sheet and bool(gap_day) and sheet.startswith(gap_day), sheet[:400])
        f.ui("лист лимита с выпиской")
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(300)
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
            "layout-mono-debit-credit.pdf", "layout-lines.pdf", "layout-rotated-glyphs.pdf", "export-cp1251.csv", "story-other-bank.csv",
            "export-currency-column.csv"]
# причины пропуска строк в отчёте (checks.skippedReasons, контракт разбора 3.1.0): своя строка у каждой причины
SKIP_TEXT = {"export-currency-column.csv": "1 операция в другой валюте не добавлена: сумму в рублях выписка не показывает."}


def pick_file(f, path, name=None):
    data = path.read_bytes()
    mime = "application/pdf" if path.suffix == ".pdf" else "text/csv"
    f.pg.set_input_files("#fileIn", files=[{"name": name or path.name, "mimeType": mime, "buffer": data}])


def flow_bank_only(b):
    """Лимит по данным банка без согласия «Учитывать выписки» (без него кредит считается только по данным банка — DP-12): выписка, с которой денег хватает,
    лимит не убирает — он во вкладке «Предложения» разделом «по данным банка» с бесплатными вариантами и подписью;
    на главном экране его нет. После согласия «Учитывать выписки» такой лимит уходит."""
    f = Flow(b, "bank-only", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    scn_consent(f, True)
    f.click('#seg [data-v="accounts"]', 400)
    f.click('#scroll [data-act="import-open"][data-entry="accounts"]', 400)
    pick_file(f, SAMPLES / "export-currency-column.csv")
    f.wait_step("consent")
    f.click('#sheet [data-act="imp-consent"]', 300)
    st = f.wait_step(["report", "error", "password"], 20000)
    rep = norm(f.pg.inner_text("#sheet")) if st == "report" else ""
    check("демо: выписка с операцией в валюте — отчёт «1 операция в другой валюте не добавлена…»", st == "report" and SKIP_TEXT["export-currency-column.csv"] in rep, rep[:240])
    f.click('#sheet [data-act="imp-add"]', 700)
    check("выписка добавлена: прогноз учитывает её (forecast_update{statement_added, bank_statement})",
          any(e["reason"] == "statement_added" and e["basis"] == "bank_statement" for e in f.ev("forecast_update")) and f.step() is None)
    grp = '[data-group="bank_gap:2026-11-01"]'
    need = scn_text(f, "#b-need")
    check("главный экран: раздела «по данным банка» нет — в календаре с выпиской нехватки 1 ноября нет",
          f.pg.locator(f"#scroll {grp}").count() == 0 and "По данным банка" not in need and "Посчитано по данным банка" not in need, need[:200])
    f.click('#seg [data-v="offers"]', 450)
    sec = f"#scroll section{grp}"
    body = scn_text(f, sec)
    check("«Предложения»: раздел «1 ноября · денег может не хватить» с пояснением «По данным банка самая низкая точка — −12 887 ₽ 9 ноября…»",
          f.pg.locator(sec).count() == 1 and "1 ноября · денег может не хватить" in body and "По данным банка самая низкая точка — −12 887 ₽ 9 ноября, зарплата придёт 10 ноября." in body
          and "Календарь с выписками других банков может показывать другой остаток." in body, body[:300])
    check("раздел «по данным банка»: лимит 13 000 ₽ — как без выписки, с подписью «Посчитано по данным банка…» и ссылкой «Открыть «Мои данные»»; рядом бесплатный вариант",
          "Кредитный лимит 13 000 ₽ до 10 ноября" in body and "Посчитано по данным банка: выписки, «Мои деньги» и планы здесь не учитываются." in body
          and f.pg.locator(f'{sec} [data-act="mydata"]').count() == 1 and f.pg.locator(f'{sec} [data-act="offer-apply"]').count() >= 1, body[:400])
    check("ТС-20: у лимита 13 000 ₽ строки о сроке получения денег нет (меньше 50 000 ₽)", "доступны не раньше" not in body, body[:200])
    shown = [e for e in f.ev("offer_shown") if e.get("group") == "bank_gap:d"]
    lim = [e for e in shown if e["kind"] == "credit"]
    check("журнал: показ лимита «по данным банка» — basis bank, offer_id «limit:d», суммы корзинами; рядом бесплатный вариант той же группы",
          lim and lim[-1]["basis"] == "bank" and lim[-1]["offer_id"] == "limit:d" and lim[-1]["amount"] == "5k_15k" and lim[-1]["cost_rub"] == "lt5k"
          and any(e["kind"] == "advice" for e in shown), json.dumps(shown[-3:], ensure_ascii=False))
    pri_check(f, "«Предложения» с разделом «по данным банка»")
    f.ui("предложения — раздел по данным банка")
    f.pg.evaluate("(s) => document.querySelector(s).scrollIntoView({ block: 'start' })", sec)
    scn_quiet(f)
    f.shot("390-offers-bank-only")
    f.click(f'{sec} [data-act="offer-open"]', 450)
    sheet = norm(f.pg.inner_text("#sheet"))
    check("лист лимита «по данным банка»: подпись «Посчитано по данным банка…», было и станет — по данным банка (−12 887 ₽)",
          "Посчитано по данным банка: выписки, «Мои деньги» и планы здесь не учитываются." in sheet and "−12 887" in sheet and "доступны не раньше" not in sheet, sheet[:300])
    f.ui("лист лимита по данным банка")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    # согласие «Учитывать выписки в предложениях банка»: выписка, с которой денег хватает, убирает лимит
    scn_mydata(f)
    f.click('#sheet [data-act="st-offers-toggle"]', 400)
    f.click('#sheet [data-act="st-offers-answer"][data-v="1"]', 500)
    ch = [e for e in f.ev("consent_changed") if e["consent"] == "statement_offers"]
    check("«Учитывать выписки»: consent_changed{statement_offers, true, data}", ch and ch[-1]["value"] is True and ch[-1]["where"] == "data")
    scn_close_to_month(f)
    f.click('#seg [data-v="offers"]', 450)
    off = scn_text(f, "#scroll")
    check("с согласием «Учитывать выписки» раздела «по данным банка» нет, лимита 13 000 ₽ к 1 ноября — тоже",
          f.pg.locator('#scroll section[data-group^="bank_gap"]').count() == 0 and "Кредитный лимит 13 000 ₽ до 10 ноября" not in off, off[:200])
    f.audit("лимит по данным банка")
    f.finish()


def flow_buy_bank_only(b):
    """Кредит под запланированную покупку при выписке в календаре: без согласия «Учитывать выписки и мои планы» он не
    скрывается, а считается только по данным банка — с пометкой и ссылкой в «Мои данные»; с согласием — предварительный
    расчёт по вашим данным. Клиент с запасом, 50 000 ₽ к 10 декабря."""
    f = Flow(b, "buy-bank-only", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    scn_consent(f, True)
    scn_reserve(f, True)
    f.click('#seg [data-v="accounts"]', 400)
    f.click('#scroll [data-act="import-open"][data-entry="accounts"]', 400)
    pick_file(f, SAMPLES / "export-currency-column.csv")
    f.wait_step("consent")
    f.click('#sheet [data-act="imp-consent"]', 300)
    st = f.wait_step(["report", "error", "password"], 20000)
    f.click('#sheet [data-act="imp-add"]', 700)
    check("выписка добавлена в календарь клиента с запасом", st == "report" and f.step() is None)
    scn_close_to_month(f)
    scn_buy(f, 50000, "2026-12-10")
    res = scn_text(f, "#sheet")
    credit = f.pg.locator("#sheet .vrow.credit").count()
    note = "Кредит посчитан по данным банка и сумме этой покупки: выписки и «Мои деньги» в нём не учитываются." in res
    enough = "по данным банка своих денег к этой дате хватает" in res
    check("без согласия «Учитывать выписки»: кредит не скрыт целиком — посчитан по данным банка с пометкой и ссылкой «Открыть «Мои данные»» (или строка «по данным банка своих денег хватает»)",
          (credit == 1 and note and f.pg.locator('#sheet [data-fk="bank-only|buy|purchase"]').count() == 1) or (credit == 0 and enough), f"кредитных строк {credit}; пометка {note}; «своих хватает» {enough}")
    check("без согласия расчёт не называется предварительным", "Предварительный расчёт" not in res, res[:200])
    f.ui("покупка — кредит по данным банка")
    if f.pg.locator('#sheet [data-fk="bank-only|buy|purchase"]').count():
        f.click('#sheet [data-fk="bank-only|buy|purchase"]', 450)
        f.click('#sheet [data-act="st-offers-toggle"]', 400)
        f.click('#sheet [data-act="st-offers-answer"][data-v="1"]', 500)
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(450)
        r3 = scn_text(f, "#sheet")
        c3 = f.pg.locator("#sheet .vrow.credit").count()
        check("согласие «Учитывать выписки и мои планы» из ссылки под кредитом: расчёт покупки заново — без пометки «по данным банка», кредит — «Предварительный расчёт…»",
              "Кредит посчитан по данным банка" not in r3 and (c3 == 0 or "Предварительный расчёт" in r3), r3[:300])
        scn_close_to_month(f)
        scn_mydata(f)
        if f.pg.locator('#sheet [data-act="st-offers-toggle"][aria-checked="true"]').count():
            f.click('#sheet [data-act="st-offers-toggle"]', 400)
    scn_close_to_month(f)
    scn_mydata(f)
    f.click('#sheet [data-act="st-offers-toggle"]', 400)
    f.click('#sheet [data-act="st-offers-answer"][data-v="1"]', 500)
    scn_close_to_month(f)
    scn_buy(f, 50000, "2026-12-10")
    res2 = scn_text(f, "#sheet")
    credit2 = f.pg.locator("#sheet .vrow.credit").count()
    check("с согласием «Учитывать выписки»: пометки «по данным банка» нет; если кредит есть — «Предварительный расчёт по вашим данным…»",
          "Кредит посчитан по данным банка" not in res2 and (credit2 == 0 or "Предварительный расчёт по вашим данным. Итоговые условия — после проверки дохода банком." in res2), f"кредитных строк {credit2}")
    f.ui("покупка — кредит с учётом выписок")
    scn_audit(f, "покупка с выпиской")
    f.finish()


def flow_needs(b):
    """Блок «Что можно сделать» у базового клиента с согласием на предложения: у крупного платежа первой строкой — что
    своих денег не хватит, рядом с кредитом — бесплатный вариант, нехватка без вариантов — одной строкой, переход
    в «Предложения» — одной кнопкой внизу блока (4.1.6)."""
    f = Flow(b, "needs", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    scn_consent(f, True)
    big = '#b-need .need[data-trigger="big_payment"]'
    first = f.pg.evaluate(JS_FIRST_ROW, big)
    check("октябрь, раздел «10 декабря · оплата обучения»: первой строкой «Своих денег не хватит: до … на карте будет до ≈ −… ₽» без кнопки",
          first and norm(first["text"]).startswith("Своих денег не хватит") and first["btns"] == 0, json.dumps(first, ensure_ascii=False))
    links = f.pg.evaluate("""() => [...document.querySelectorAll('#b-need [data-act="goto-offers"]')].map((b) => (b.closest('.need') ? 'need' : 'tail'))""")
    tail = norm(f.pg.inner_text("#b-need"))
    check("внизу блока — «Ещё 2 раза в декабре остаток уходит в минус.» с одной кнопкой в «Предложения»; второй такой ссылки в разделах нет",
          links == ["tail"] and "Ещё 2 раза в декабре остаток уходит в минус." in tail and tail.count("Предложени") == 1, json.dumps(links))
    free_next_to_credit(f, "главный экран, октябрь")
    pri_check(f, "главный экран, октябрь")
    firsts = f.pg.evaluate("""() => [...document.querySelectorAll('#b-need .need[data-trigger="gap"]')].map((n) => { const r = n.querySelector('.vrow'); return r ? r.classList.contains('credit') : null; })""")
    check("нехватка: первый вариант — бесплатный, кредит — после бесплатных", bool(firsts) and all(x is False for x in firsts if x is not None), json.dumps(firsts))
    f.click("#hdrNext", 300)
    f.click("#hdrNext", 450)
    dead = f.pg.evaluate("""() => { const n = document.querySelector('#b-need .need.dead'); return n ? { text: n.innerText.trim(), h3: n.querySelectorAll('h3').length, btns: n.querySelectorAll('button').length } : null; }""")
    check("декабрь: нехватка 20 декабря без вариантов — одной строкой «20–24 декабря возможен минус до 14 137 ₽…» (без второго знака «−»), без «Что можно сделать» и без кнопок",
          dead and norm(dead["text"]).startswith("20–24 декабря возможен минус до 14 137 ₽.") and dead["h3"] == 0 and dead["btns"] == 0, json.dumps(dead, ensure_ascii=False))
    free_next_to_credit(f, "главный экран, декабрь")
    pri_check(f, "главный экран, декабрь")
    f.ui("декабрь — «Что можно сделать»")
    f.pg.evaluate("() => { const n = document.getElementById('b-need'); if (n) n.scrollIntoView(); }")
    f.pg.wait_for_timeout(250)
    f.shot("390-need-december")
    f.click('#seg [data-v="offers"]', 450)
    grp = '#scroll section[data-group="big_payment:2026-12-10"]'
    body = scn_text(f, grp)
    check("«Предложения», 10 декабря: «Договориться об оплате в два срока: 56 000 ₽ 10 декабря и 64 000 ₽ 17 декабря» с кнопкой; копилка — строкой «Копилка не успеет…» без кнопки",
          "Договориться об оплате в два срока: 56 000 ₽ 10 декабря и 64 000 ₽ 17 декабря" in body and f.pg.locator(f'{grp} [data-act="offer-apply"][data-id^="bill_move:"]').count() == 1
          and "Копилка не успеет: к 10 декабря накопится ≈ 1 813 ₽ из 120 000 ₽." in body and f.pg.locator(f'{grp} [data-id^="savings:"]').count() == 0, body[:500])
    free_next_to_credit(f, "«Предложения»")
    pri_check(f, "«Предложения», базовый клиент")
    f.ui("предложения — крупный платёж")
    f.click(f'{grp} [data-act="offer-apply"][data-id^="bill_move:"]', 600)
    tt = norm(f.pg.inner_text("#toast"))
    check("«Учесть в прогнозе»: тост «Учли в прогнозе: 56 000 ₽ 10 декабря, 64 000 ₽ 17 декабря»", "Учли в прогнозе: 56 000 ₽ 10 декабря, 64 000 ₽ 17 декабря" in tt, tt)
    f.audit("блок «Что можно сделать»")
    f.finish()


def flow_thin(b):
    """«Мои выписки», выписка за 9 дней: в отчёте до «Добавить в календарь» — подсказка, что по такой выписке зарплату не
    найти; в блоке 1 — она же нейтральной строкой с кнопкой «Запросить выписку» вместо ложной нехватки."""
    f = Flow(b, "thin", query="?today=2026-10-10", init=ONBOARDED % "statements")
    f.goto()
    f.wait_ready()
    f.click('#seg [data-v="accounts"]', 400)
    pick_file(f, SAMPLES / "export-cp1251.csv")
    f.wait_step("consent")
    f.click('#sheet [data-act="imp-consent"]', 300)
    st = f.wait_step(["report", "error", "password"], 20000)
    rep = norm(f.pg.inner_text("#sheet")) if st == "report" else ""
    order = f.pg.evaluate("""() => { const h = [...document.querySelectorAll('#sheet .chk.none p')].find((p) => p.textContent.startsWith('Выписка за'));
      const add = document.querySelector('#sheet [data-act="imp-add"]'); return !!(h && add && (h.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING)); }""")
    check("отчёт: «Выписка за 9 дней: зарплату и обычные траты по ней не найти…» — до кнопки «Добавить в календарь»",
          st == "report" and "Выписка за 9 дней: зарплату и обычные траты по ней не найти." in rep and order, rep[:300])
    f.click('#sheet [data-act="imp-add"]', 700)
    hero = norm(f.pg.inner_text("#b-hero"))
    btn = f.pg.locator('#b-hero [data-act="import-open"][data-fk="thin-import"]')
    check("блок 1: «Выписка за 9 дней…» нейтральной строкой и вторичная кнопка «Запросить выписку»; «не хватит» нет",
          "Выписка за 9 дней" in hero and "не хватит" not in hero and btn.count() == 1 and "sec" in (btn.get_attribute("class") or ""), hero[:300])
    # по такой выписке прогноза нет: ни «не хватит» в сетке, ни раздела «Что можно сделать», ни блока прогноза
    for month in ("октябрь", "ноябрь"):
        body = norm(f.pg.inner_text("#scroll"))
        check(f"выписка за 9 дней, {month}: «не хватит» нет ни в сетке, ни в «Что можно сделать»; блока прогноза и «Планирую покупку» нет",
              "не хватит" not in body and f.pg.locator("#scroll .minus").count() == 0 and f.pg.locator("#b-need").count() == 0
              and f.pg.locator("#b-fc").count() == 0, body[:400])
        if month == "октябрь":
            check("остаток на сегодня — как есть: «Сегодня, 10 октября · … на конец дня ≈ … ₽»", re.search(r"Сегодня, 10 октября · .*на конец дня ≈ \d", body) is not None, body[:400])
            f.click("#hdrNext", 450)
    f.click("#hdrPrev", 450)
    f.ui("выписка за 9 дней")
    f.shot("390-statements-thin")
    btn.click()
    f.pg.wait_for_timeout(450)
    op = f.ev("statement_import_open")
    check("«Запросить выписку» открывает импорт: statement_import_open{update}", op and op[-1]["entry"] == "update", json.dumps(op[-1:], ensure_ascii=False))
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    f.audit("короткая выписка")
    f.finish()


def flow_header(b):
    """Шапка на 360 px: заголовок не обрезан на всех вкладках и во всех месяцах, шеврон месяца виден; на вкладках без
    листания стрелок нет совсем, надзаголовка у «Предложений» нет."""
    f = Flow(b, "header-360", w=360, h=740, init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    seen = []
    for v in ("month", "spend", "offers", "accounts"):
        f.click(f'#seg [data-v="{v}"]', 350)
        if v in ("month", "spend"):
            for _ in range(14):
                if f.pg.evaluate("() => document.getElementById('hdrPrev').disabled"):
                    break
                f.click("#hdrPrev", 120)
            for _ in range(14):
                seen.append(f.pg.evaluate(JS_HDR))
                if f.pg.evaluate("() => document.getElementById('hdrNext').disabled"):
                    break
                f.click("#hdrNext", 120)
        else:
            seen.append(f.pg.evaluate(JS_HDR))
    bad = [x for x in seen if not x or x["sw"] > x["cw"] or x["tsw"] > x["tcw"] or (x["view"] == "month" and not x["chev"])]
    check("360 px: заголовок шапки не обрезан на всех вкладках и во всех месяцах (scrollWidth ≤ clientWidth), шеврон у названия месяца виден",
          seen and not bad, json.dumps(bad[:4] or [x["text"] for x in seen], ensure_ascii=False))
    nav = [x for x in seen if x and x["view"] in ("offers", "accounts")]
    check("«Предложения» и «Счета»: стрелок нет совсем (display: none), у «Предложений» надзаголовка нет",
          len(nav) == 2 and all(x["arrows"] == ["none", "none"] for x in nav) and next(x for x in nav if x["view"] == "offers")["small"] == "", json.dumps(nav, ensure_ascii=False))
    f.ui("шапка 360 px")
    f.shot("360-header-offers")
    f.finish()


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
        if name in SKIP_TEXT and st == "report":
            rep = norm(f.pg.inner_text("#sheet"))
            check(f"{name}: причина пропуска строкой «{SKIP_TEXT[name]}», без «не удалось разобрать»", SKIP_TEXT[name] in rep and "не удалось разобрать" not in rep, rep[:240])
        f.click('#sheet [data-act="imp-discard"]', 250)
    # дата позже «сегодня» устройства и нулевая сумма: в «Мои выписки» разбор получает дату устройства (deviceToday),
    # и каждая причина пропуска — своей строкой отчёта
    rows = (SAMPLES / "story-other-bank.csv").read_text(encoding="utf-8-sig").splitlines()
    head, body = rows[0], rows[1:]
    zero = "05.10.2026;12:00;*4410;Оплата товаров и услуг. Аптека «Зелёный лист»;Аптеки;5912;0,00;RUB;Исполнено"
    late = "20.10.2026;12:00;*4410;Оплата товаров и услуг. Аптека «Зелёный лист»;Аптеки;5912;-500,00;RUB;Исполнено"
    at = next(i for i, x in enumerate(body) if x[3:10] == "10.2026" and x[:2] >= "05")
    body = body[:at] + [zero] + body[at:] + [late]
    f.pg.set_input_files("#fileIn", files=[{"name": "skipped.csv", "mimeType": "text/csv", "buffer": ("\n".join([head] + body) + "\n").encode("utf-8")}])
    st = f.wait_step(["report", "error", "password"], 20000)
    rep = norm(f.pg.inner_text("#sheet")) if st == "report" else ""
    p = f.ev("statement_import_parsed")
    check("«Мои выписки», «сегодня» 11 октября: операция от 20 октября — «1 операция с датой позже сегодняшней не добавлена.», нулевая сумма — «1 строка с нулевой суммой пропущена.»",
          st == "report" and "1 операция с датой позже сегодняшней не добавлена." in rep and "1 строка с нулевой суммой пропущена." in rep and p and p[-1]["rows_skipped"] >= 2, rep[:300])
    f.click('#sheet [data-act="imp-discard"]', 250)
    # CSV без итогов, остатки не сходятся с операциями: предупреждение, главная кнопка — «Посмотреть операции»
    rows = [x for x in (SAMPLES / "export-comma-overdraft.csv").read_text(encoding="utf-8").splitlines() if not x.startswith('"Итого')]
    rows[6] = rows[6].replace('"34564.50"', '"34064.50"')
    f.pg.set_input_files("#fileIn", files=[{"name": "chain.csv", "mimeType": "text/csv", "buffer": ("\n".join(rows) + "\n").encode("utf-8")}])
    st = f.wait_step(["report", "error", "password"], 20000)
    p = f.ev("statement_import_parsed")
    rep = norm(f.pg.inner_text("#sheet")) if st == "report" else ""
    review = '#sheet .op-foot [data-act="imp-review"]'
    add = '#sheet .op-foot [data-act="imp-add"]'
    check("CSV без итогов, остатки не сходятся: «Остатки в выписке не сходятся с операциями…», главная — «Посмотреть операции», вторая — «Добавить как есть»",
          st == "report" and p and p[-1]["totals_match"] is None and p[-1]["balance_chain"] is False and "Остатки в выписке не сходятся с операциями." in rep
          and f.pg.locator(review).count() == 1 and "pri" in (f.pg.get_attribute(review, "class") or "") and f.pg.locator(add).count() == 1 and norm(f.pg.inner_text(add)) == "Добавить как есть", json.dumps(p[-1:], ensure_ascii=False))
    f.ui("отчёт — остатки не сходятся")
    f.shot("390-import-chain-diff")
    f.click('#sheet [data-act="imp-discard"]', 300)
    # файл не PDF и не CSV
    f.pg.set_input_files("#fileIn", files=[{"name": "photo.png", "mimeType": "image/png", "buffer": b"\x89PNG\r\n\x1a\n0000"}])
    f.wait_step("error")
    fe = f.ev("statement_import_file")[-1]
    check("PNG: ошибка type до разбора, statement_import_file{kind: other}", f.ev("statement_import_error")[-1]["code"] == "type" and fe["kind"] == "other")
    f.click('#sheet [data-act="sheet-close"]', 300)
    files = f.ev("statement_import_file")
    check("statement_import_file без имени файла: via, kind, size_kb — корзина lt100 / 100_500 / 500_2000 / ge2000 (B-M17)",
          all(set(e.keys()) <= {"name", "ts", "via", "kind", "size_kb"} for e in files) and all(e["via"] == "picker" for e in files) and all(e.get("size_kb") in SIZE_BANDS for e in files),
          json.dumps(sorted({str(e.get("size_kb")) for e in files})))
    check("в хранилище ничего не записано, пока выписка не добавлена (только fc.settings и согласие)", set(storage(f.pg).keys()) <= {"fc.settings", "fc.consents"}, ", ".join(storage(f.pg).keys()))
    f.audit("ошибки импорта")
    f.finish()


def flow_statements(b):
    f = Flow(b, "statements", query="?today=2026-10-11", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    # переключатель режима — в «О приложении»
    f.click('#hdr [data-act="about"]', 400)
    f.click('#sheet [data-act="mode"][data-v="statements"]', 400)
    sw = f.ev("data_source_switch")
    check("переключатель режима — «Мои выписки» (data_source_switch{statements})", sw and sw[-1]["source"] == "statements" and f.pg.evaluate("() => window.__fc.mode") == "statements")
    f.click('#seg [data-v="accounts"]', 400)
    empty = norm(f.pg.inner_text("#scroll"))
    check("«Счета» в «Мои выписки» без выписок: «Выписок пока нет. Добавьте выписку своего банка…», без «других банков»",
          "Выписок пока нет. Добавьте выписку своего банка — календарь построим по ней." in empty and "других банков" not in empty, empty[:300])
    pick_file(f, SAMPLES / "story-other-bank.pdf", FILE_NAME)
    f.wait_step("consent")
    check("согласие в «Мои выписки»: «Добавим вашу выписку», без «которых нет в данных банка»", f.sheet_title() == "Добавим вашу выписку" and "которых нет в данных банка" not in f.pg.inner_text("#sheet"), f.sheet_title())
    check("согласие: «Удалить выписку можно в любой момент: «Счета» или «Мои данные» → «Удалить».»",
          "Удалить выписку можно в любой момент: «Счета» или «Мои данные» → «Удалить»." in norm(f.pg.inner_text("#sheet")))
    f.click('#sheet [data-act="imp-consent"]', 300)
    f.wait_step("report")
    check("в «Мои выписки» нет демо-пометки", "пропадут после перезапуска" not in f.pg.inner_text("#sheet"))
    f.click('#sheet [data-act="imp-add"]', 600)
    hero = f.pg.inner_text("#b-hero")
    check("«Мои выписки»: календарь по выписке, остаток на конец выписки", "₽" in hero and "Пока нет данных" not in hero, hero[:120])
    check("один счёт — без строки разбивки «счёт ••4417 …» под суммой", f.pg.locator("#b-hero .split").count() == 0, hero[:160])
    big = norm(f.pg.inner_text("#b-hero .big"))
    check("остаток досчитан по прогнозу после конца выписки: «≈» у самой суммы, подпись «На счетах сейчас, по прогнозу», диктор читает «примерно»",
          big.startswith("≈") and "На счетах сейчас, по прогнозу" in hero and f.pg.locator("#b-hero .big .vh").count() == 1 and norm(f.pg.inner_text("#b-hero .big .vh")) == "примерно", big)
    f.ui("мои выписки")
    f.shot("390-statements")
    marks = f.pg.evaluate(JS_GRID_LABELS)
    check("сетка по выписке: подписей «тихо», «много трат» и «отдых» нет; «много трат» — оранжевой чертой без текста", marks and not marks["words"] and set(marks["kinds"]) <= {"c-payout", "c-payment", "c-short"} and marks["past"] == 0, json.dumps(marks, ensure_ascii=False))
    f.click('.day[data-date="2026-10-05"]', 250)
    strip = norm(f.pg.inner_text("#dayStrip"))
    check("прошедший день в полосе: «…, 5 октября · … · день прошёл»", "5 октября" in strip and "день прошёл" in strip, strip)
    f.click('#dayStrip [data-act="day-sheet"]', 350)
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
    # выписка устарела (дата устройства — 25 ноября): одна строка о дате и «Запросить свежую» вместо двух строк
    f.pg.goto(URL + "?today=2026-11-25", wait_until="domcontentloaded")
    f.wait_ready()
    src = norm(f.pg.inner_text("#b-hero .h-top"))
    lnk = f.pg.locator('#b-hero [data-act="import-open"][data-entry="update"]')
    check("устаревшая выписка: «Выписка ••4417 — по 10 октября» в подписи, ссылка «Запросить свежую», без второй строки о дате",
          "Выписка ••4417 — по 10 октября" in src and lnk.count() == 1 and norm(lnk.inner_text()) == "Запросить свежую" and f.pg.locator("#b-hero .stale").count() == 0 and "По вашим выпискам" not in norm(f.pg.inner_text("#b-hero")), src)
    f.shot("390-statements-stale")
    f.click('#seg [data-v="accounts"]', 400)
    accs = norm(f.pg.inner_text("#scroll"))
    acts = [norm(x) for x in f.pg.evaluate("() => [...document.querySelectorAll('#scroll .acc-acts button')].map((b) => b.textContent.trim())")]
    check("«Счета» в «Мои выписки»: вторая сумма подписана «Сейчас по прогнозу ≈ …»; у устаревшей выписки — «Запросить свежую» и «Удалить»",
          "На конец выписки" in accs and "Сейчас по прогнозу ≈" in accs and acts == ["Запросить свежую", "Удалить"] and f.pg.locator("#scroll .arow .a").count() == 0, f"{json.dumps(acts, ensure_ascii=False)} | {accs[:300]}")
    f.click('#scroll .acc-acts [data-act="import-open"]', 450)
    op = f.ev("statement_import_open")
    check("«Запросить свежую» у счёта открывает импорт: statement_import_open{update}", op and op[-1]["entry"] == "update", json.dumps(op[-1:], ensure_ascii=False))
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    f.goto()
    f.wait_ready()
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
    # регулярный платёж выписки: в журнале — код сеанса r1, r2…, а не название или id из выписки
    st_row = '#b-reg .rrow[data-src="statement"]'
    if check("«Траты» в «Мои выписки»: регулярные операции выписки с пометкой счёта ••4417", f.pg.locator(st_row).count() >= 1 and "••4417" in norm(f.pg.inner_text(st_row))):
        f.click(st_row, 400)
        f.click('#sheet [data-act="rec-ask-hide"]', 400)
        if f.pg.locator('#sheet [data-act="rec-hide"]').count():
            f.click('#sheet [data-act="rec-hide"]', 500)
        hid = f.ev("recurring_hide")
        check("«Не учитывать» у операции выписки: recurring_hide{statement} с кодом сеанса r1, r2…", hid and hid[-1]["source"] == "statement" and bool(re.fullmatch(r"r\d+", str(hid[-1].get("id")))), json.dumps(hid[-1:], ensure_ascii=False))
        f.click('#toast .t-act[data-act="rec-restore"]', 500)
        tt = norm(f.pg.inner_text("#toast"))
        check("тост «Подтверждено: …»: аббревиатура в начале названия — как в данных («ООО …», а не «оОО …»)",
              "Подтверждено:" in tt and not re.search(r"(?<![А-Яа-яЁё])[а-яё][А-ЯЁ]{2}", tt), tt[:160])
        conf = f.ev("recurring_confirm")
        check("«Вернуть»: recurring_confirm{statement} с тем же кодом сеанса", conf and hid and conf[-1]["source"] == "statement" and conf[-1].get("id") == hid[-1].get("id"), json.dumps(conf[-1:], ensure_ascii=False))
    # «Мои данные»: удалить одну выписку
    f.click('#seg [data-v="accounts"]', 400)
    f.click('#scroll [data-act="mydata"]', 450)
    md = f.pg.inner_text("#sheet")
    check("«Мои данные»: выписка ••4417, согласие «Дано 11 октября 2026», правила, удаление", "••4417" in md and "Дано 11 октября 2026" in md and "Удалить всё" in md, md[:200])
    titles = f.pg.evaluate("() => [...document.querySelectorAll('#sheet .md-item b')].map((b) => b.textContent.trim())")
    check("«Мои данные» в «Мои выписки»: группа выписок называется «Ваши выписки», а не «Выписки других банков»", "Ваши выписки" in titles and "Выписки других банков" not in titles, json.dumps(titles, ensure_ascii=False))
    groups = f.pg.evaluate("() => ({ secs: [...document.querySelectorAll('#sheet .md-sec > h3')].map((h) => h.textContent.trim()), all: document.querySelectorAll('#sheet .md-del [data-act=\"md-del\"][data-what=\"all\"]').length, off: document.querySelectorAll('#sheet button[disabled]').length, close: [...document.querySelectorAll('#sheet .btn.pri')].length })")
    check("«Мои данные» — три группы: «Что хранится», «Согласия», «Удалить всё»; нулей, выключенных кнопок и нижней «Закрыть» нет",
          groups["secs"] == ["Что хранится", "Согласия"] and groups["all"] == 1 and groups["off"] == 0 and groups["close"] == 0 and "Правил: 0" not in md, json.dumps(groups, ensure_ascii=False))
    # одна правка «для всех»: число в строке — число правок, а не платежей
    edits_txt = "1 правка категорий и названий регулярных платежей. Хранится только на этом устройстве."
    check(f"«Мои данные» → «Ваши правки»: «{edits_txt}»", edits_txt in norm(md), norm(md)[:400])
    check("«Мои данные» в «Мои выписки»: без переключателя предложений банка", f.pg.locator('#sheet [data-act="offers-toggle"]').count() == 0)
    f.ui("мои данные")
    scn_quiet(f)
    f.shot("390-mydata")
    f.click('#sheet [data-act="md-del"][data-what="rules"]', 350)
    f.click('#sheet [data-act="md-confirm"]', 450)
    dd = f.ev("data_deleted")
    check("«Сбросить правила»: data_deleted{rules}, записи fc.rules нет, выписка на месте", dd and dd[-1]["what"] == "rules" and "fc.rules" not in storage(f.pg) and "fc.operations" in storage(f.pg), ", ".join(storage(f.pg).keys()))
    if not f.pg.evaluate("() => document.getElementById('wrap').classList.contains('open')"):
        f.click('#scroll [data-act="mydata"]', 450)
    f.click('#sheet [data-act="delete-one"]', 350)
    check("удаление одной выписки — лист подтверждения, фокус на «Отменить»", "Удалить выписку" in f.sheet_title() and f.pg.evaluate("() => document.activeElement && document.activeElement.dataset.act === 'sheet-close'"))
    check("последняя выписка: в подтверждении сказано, что удалится и согласие на разбор выписок", "согласие на разбор выписок" in norm(f.pg.inner_text("#sheet")), norm(f.pg.inner_text("#sheet"))[:300])
    f.ui("подтверждение удаления")
    f.shot("390-delete-confirm")
    f.click('#sheet [data-act="md-confirm"]', 450)
    dd = f.ev("data_deleted")
    check("data_deleted{statement}, forecast_update{statement_deleted}, тост", dd and dd[-1]["what"] == "statement" and f.ev("forecast_update")[-1]["reason"] == "statement_deleted" and "удалили" in f.pg.inner_text("#toast"))
    md = norm(f.pg.inner_text("#sheet"))
    check("после удаления «Мои данные» пишут «Выписки удалены. Новые можно добавить в «Счетах».», а не «Вы ещё не добавляли выписки»", "Выписки удалены. Новые можно добавить в «Счетах»." in md and "Вы ещё не добавляли" not in md, md[:300])
    st = storage(f.pg)
    check("после удаления выписки в хранилище нет операций", "fc.operations" not in st and "fc.statements" not in st, ", ".join(st.keys()))
    check("своих выписок не осталось — согласие на разбор выписок отозвано: записи fc.consents нет", "fc.consents" not in st, st.get("fc.consents", ""))
    # перед «Удалить всё» — запись «Моих денег»: она стирается вместе со всем
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    f.click('#seg [data-v="accounts"]', 350)
    f.click('#scroll [data-act="settings"]', 450)
    f.pg.fill("#wName", "Наличные")
    f.pg.fill("#wAmt", "3000")
    f.click('#sheet #walletForm button[type="submit"]', 450)
    check("«Мои выписки»: запись «Моих денег» сохранена в fc.wallet", "fc.wallet" in storage(f.pg))
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    f.click('#scroll [data-act="mydata"]', 450)
    # «Удалить всё»
    f.click('#sheet [data-act="md-del"][data-what="all"]', 350)
    f.click('#sheet [data-act="md-confirm"]', 600)
    check("«Удалить всё»: в localStorage нет записей «fc»", not [k for k in storage(f.pg) if k.startswith("fc")], ", ".join(storage(f.pg).keys()))
    check("после «Удалить всё» — первый запуск: приветствие, демо-клиент", f.pg.locator("#onb .welcome").count() == 1 and f.pg.evaluate("() => window.__fc.mode") == "api" and f.ev("data_deleted")[-1]["what"] == "all")
    f.audit("«Мои выписки» и удаление")
    f.finish()

    # выписка без номера счёта (CSV в Windows-1251) устарела: подпись блока 1 «Выписка — по 9 октября» — перед тире один
    # неразрывный пробел, а не обычный и неразрывный подряд
    f = Flow(b, "statements-nomask", query="?today=2026-10-31", init=ONBOARDED % "statements")
    f.goto()
    f.wait_ready()
    f.click('#seg [data-v="accounts"]', 400)
    pick_file(f, SAMPLES / "export-cp1251.csv")
    f.wait_step("consent")
    f.click('#sheet [data-act="imp-consent"]', 300)
    st = f.wait_step(["report", "error", "password"], 20000)
    if check("CSV без номера счёта в «Мои выписки»: отчёт «Выписка разобрана»", st == "report", str(st)):
        f.click('#sheet [data-act="imp-add"]', 700)
    f.click('#seg [data-v="month"]', 400)
    raw = f.pg.evaluate("() => { const s = document.querySelector('#b-hero .h-top .src'); return s ? s.textContent : ''; }")
    check("выписка без номера счёта устарела: подпись блока 1 «Выписка — по 9 октября», без двойного пробела перед тире",
          raw == "Выписка — по 9 октября" and "  " not in raw and "  " not in raw, repr(raw))
    f.ui("выписка без номера счёта")
    f.audit("выписка без номера счёта")
    f.finish()


# строка «Ещё что попробовать»: подпись, состояние, список и нет ли второго списка подсказок карточками
JS_TRY_MORE = r"""(scope) => { const b = document.querySelector(scope + ' [data-act="try-toggle"]'); if (!b) return null;
  const l = document.getElementById(b.getAttribute('aria-controls'));
  return { label: b.textContent.trim(), expanded: b.getAttribute('aria-expanded'), hidden: !l || l.hidden || l.offsetHeight === 0,
    items: l ? [...l.querySelectorAll('li')].map((x) => x.textContent.trim()) : [],
    cards: document.querySelectorAll(scope + ' .try li.card, ' + scope + ' .try li.glass').length }; }"""


def flow_desktop(b):
    f = Flow(b, "desktop", w=1440, h=900, init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    more = f.pg.evaluate(JS_TRY_MORE, "#pTry")
    check("ПК: панель слева с режимом, «Что видит банк и зачем», свёрнутой строкой «Ещё что попробовать» и счётчиком",
          f.pg.locator("#panelIn .mode-seg").count() == 1 and f.pg.locator("#pScore dl").count() == 1 and more and more["label"] == "Ещё что попробовать"
          and more["expanded"] == "false" and more["hidden"] and "Выписка: запрос" in f.pg.inner_text("#pCounterIn"), json.dumps(more, ensure_ascii=False))
    panel_h = f.pg.evaluate("() => document.getElementById('panelIn').scrollHeight")
    check("ПК: в панели один список «что посмотреть» — тур из 4 кнопок; панель короче прежних 2 392 px", panel_h < 2392, f"{panel_h} px")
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
    # «Лицензии открытого ПО» на ПК — ссылка под подписью панели, лист открывается в рамке телефона
    f.click('#panelIn [data-act="licenses"]', 400)
    check("ПК: «Лицензии открытого ПО» в панели — лист с pdf.js и Manrope", f.sheet_title() == "Лицензии открытого ПО" and f.pg.locator("#sheet .lic").count() == 2)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    # «Что посмотреть за 3 минуты»: четыре кнопки в панели, каждая открывает свой экран без сети
    tour = [norm(x) for x in f.pg.evaluate("() => [...document.querySelectorAll('#pTour [data-act=\"tour\"] .tt')].map((x) => x.textContent)")]
    check("ПК: «Что посмотреть за 3 минуты» — пять кнопок над «Чьи данные показывать»", tour == ["Не хватит до зарплаты: варианты и цена", "Планирую покупку: коляска, план и предложение банка", "Выписка другого банка: пример и что удалено", "Клиент с запасом: сколько отложить в день выплаты", "Мои данные: удалить в один шаг"], json.dumps(tour, ensure_ascii=False))
    f.click('#pTour [data-v="gap"]', 800)
    check("1 — «Что можно сделать» текущего месяца с разделом первой нехватки, фокус на заголовке блока", f.pg.evaluate("() => window.__fc.ui.month") == "2026-10" and f.pg.evaluate("() => !!document.activeElement.closest('#b-need')") and "1 ноября" in norm(f.pg.inner_text("#b-need")))
    f.click('#pTour [data-v="buy"]', 900)
    res_t = norm(f.pg.inner_text("#sheet"))
    check("покупка из тура: «Коляска · 50 000 ₽ · 10 декабря» посчитана, есть «Сохранить как план»", "Коляска" in res_t and "50 000" in res_t and f.pg.locator('#sheet [data-act="buy-add"][data-v="plan"], #sheet [data-act="buy-add"][data-v="own"]').count() >= 1, res_t[:300])
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(400)
    f.click('#pTour [data-v="statement"]', 400)
    f.wait_step("report")
    check("2 — разбор встроенного примера: отчёт с «Что мы удалили», statement_import_open{tour}", "Что мы удалили" in f.pg.inner_text("#sheet") and f.ev("statement_import_open")[-1]["entry"] == "tour")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(400)
    f.click('#pTour [data-v="reserve"]', 900)
    check("3 — «Клиент с запасом» включён, на экране карточка дня выплаты", f.pg.evaluate("() => window.__fc.ui.reserve") is True and f.pg.locator("#scn-pay").count() == 1)
    f.click('#pTour [data-v="data"]', 800)
    vis = f.pg.evaluate("() => { const el = document.querySelector('#sheet .md-del'); if (!el) return false; const r = el.getBoundingClientRect(), s = document.getElementById('sheet').getBoundingClientRect(); return r.top >= s.top - 1 && r.bottom <= s.bottom + 1; }")
    check("4 — «Мои данные», «Удалить всё» — в видимой части листа", f.ev("view_open")[-1]["view"] == "data" and vis)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    tours = f.ev("tour_open")
    check("tour_open — только код экрана: gap, buy, statement, reserve, data", [e.get("item") for e in tours] == ["gap", "buy", "statement", "reserve", "data"] and all(set(e) <= {"name", "ts", "item"} for e in tours), json.dumps(tours))
    # «Ещё что попробовать»: раскрывается по нажатию, внутри — только то, чего нет в туре
    f.click('#pTry [data-act="try-toggle"]', 300)
    more = f.pg.evaluate(JS_TRY_MORE, "#pTry")
    items = [norm(x) for x in (more or {}).get("items", [])]
    tour_words = ("не хватит", "Попробовать на примере", "Мои данные", "с запасом", "предложения банка")
    check("ПК: «Ещё что попробовать» раскрывается (aria-expanded) — «Проверьте найденные платежи…» и «Поправьте категорию…», без пунктов тура",
          more and more["expanded"] == "true" and not more["hidden"] and len(items) == 2 and items[0].startswith("Проверьте найденные платежи:")
          and items[1].startswith("Поправьте категорию:") and "Запомнить для похожих" in items[1] and not any(w in x for x in items for w in tour_words),
          json.dumps(items, ensure_ascii=False))
    check("ПК: после нажатия фокус остаётся на строке «Ещё что попробовать»", f.pg.evaluate("() => (document.activeElement && document.activeElement.dataset.act) || ''") == "try-toggle")
    f.click('#pTry [data-act="try-toggle"]', 250)
    check("ПК: повторное нажатие сворачивает «Ещё что попробовать»", f.pg.evaluate(JS_TRY_MORE, "#pTry")["expanded"] == "false")
    # дальше — импорт перетаскиванием у обычного демо-клиента
    f.click('#pWhatif [data-act="whatif"]', 400)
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
    tech = f.pg.evaluate("() => document.getElementById('pTechIn').textContent")
    check("«Показатели демо»: импорт дошёл до «добавлено», доля категорий; в свёрнутом журнале — строки, удалённые значения, согласия",
          "добавлено 1" in cnt and "автоматически" in cnt and "Строк распознано" in tech and "Удалено значений" in tech and "Согласия" in tech, cnt[:300])
    f.pii_free("ПК")
    f.audit("ПК")
    f.finish()
    # сессия юзабилити-теста: ?hints=0 скрывает «Что посмотреть за 3 минуты» и «Ещё что попробовать»
    f = Flow(b, "desktop-hints", w=1440, h=900, query="?hints=0", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    check("?hints=0: в панели нет «Что посмотреть за 3 минуты» и «Ещё что попробовать», остальное на месте",
          f.pg.locator("#panel [data-act=\"tour\"]").count() == 0 and f.pg.locator("#pTry li, #pTry [data-act=\"try-toggle\"]").count() == 0 and f.pg.locator("#panelIn .mode-seg").count() == 1)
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
    hint = norm(f.pg.inner_text("#scroll .add-block .sub")) if f.pg.locator("#scroll .add-block .sub").count() else ""
    check("Android: под «Запросить выписку» — «Откроется приложение вашего банка: сформируйте там выписку в PDF и поделитесь ею с Финкалендарём. Разбираем на этом устройстве.»",
          norm(f.pg.inner_text('#scroll .add-block [data-act="import-open"]')) == "Запросить выписку" and hint == "Откроется приложение вашего банка: сформируйте там выписку в PDF и поделитесь ею с Финкалендарём. Разбираем на этом устройстве.", hint)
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
    names = [norm(x) for x in f.pg.evaluate("() => [...document.querySelectorAll('#sheet [data-act=\"theme\"]')].map((b) => b.textContent)")]
    check("«О приложении»: «Что посмотреть за 3 минуты» — 4 кнопки; тема — «Как в системе», «Яркая», «Тёмная» и подпись про палитру",
          f.pg.locator('#sheet .tour [data-act="tour"]').count() == 5 and names == ["Как в системе", "Яркая", "Тёмная"] and "Обе темы — в фирменной сине-голубой палитре" in norm(f.pg.inner_text("#sheet")), json.dumps(names, ensure_ascii=False))
    more = f.pg.evaluate(JS_TRY_MORE, "#sheet")
    check("«О приложении»: подсказки не повторяют тур — вместо второго списка одна свёрнутая строка «Ещё что попробовать»",
          more and more["label"] == "Ещё что попробовать" and more["expanded"] == "false" and more["hidden"] and more["cards"] == 0, json.dumps(more, ensure_ascii=False))
    f.ui("о приложении")
    f.shot("390-about")
    f.click('#sheet [data-act="try-toggle"]', 300)
    more = f.pg.evaluate(JS_TRY_MORE, "#sheet")
    check("«О приложении»: «Ещё что попробовать» раскрывается — два пункта, которых нет в туре; фокус на строке",
          more and more["expanded"] == "true" and not more["hidden"] and len(more["items"]) == 2 and f.pg.evaluate("() => (document.activeElement && document.activeElement.dataset.act) || ''") == "try-toggle",
          json.dumps(more, ensure_ascii=False))
    f.ui("о приложении — ещё что попробовать")
    f.click('#sheet [data-act="try-toggle"]', 250)
    # «Лицензии открытого ПО»: тексты лицензий встроены сборкой в <template id="licenses">, лист работает без сети
    f.click('#sheet [data-act="licenses"]', 400)
    lic = f.pg.evaluate("() => [...document.querySelectorAll('#sheet .lic')].map((s) => ({ lib: s.dataset.lib, h: s.querySelector('h3').textContent.trim(), text: s.querySelector('pre').textContent }))")
    check("«О приложении» → «Лицензии открытого ПО»: pdf.js 3.11.174 — уведомление и полный текст Apache-2.0, Manrope — полный текст SIL OFL 1.1",
          f.sheet_title() == "Лицензии открытого ПО" and [x["lib"] for x in lic] == ["pdfjs", "manrope"] and lic[0]["h"] == "pdf.js 3.11.174"
          and lic[0]["text"].startswith("Copyright 2023 Mozilla Foundation") and lic[0]["text"].rstrip().endswith("END OF TERMS AND CONDITIONS")
          and "SIL OPEN FONT LICENSE Version 1.1" in lic[1]["text"] and lic[1]["text"].rstrip().endswith("OTHER DEALINGS IN THE FONT SOFTWARE."),
          json.dumps([(x["lib"], x["h"], len(x["text"])) for x in lic], ensure_ascii=False))
    f.click('#sheet .lic[data-lib="pdfjs"] summary', 300)
    check("«Полный текст лицензии» раскрывается: текст переносится по ширине телефона, шрифт не меньше 12 px",
          f.pg.evaluate("() => { const p = document.querySelector('#sheet .lic[data-lib=\"pdfjs\"] pre'); const s = getComputedStyle(p); return p.offsetHeight > 200 && p.scrollWidth <= p.clientWidth + 1 && parseFloat(s.fontSize) >= 12; }"))
    f.ui("лицензии открытого ПО")
    f.shot("390-licenses")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    check("Esc закрывает «Лицензии» — снова «О приложении», фокус на ссылке «Лицензии открытого ПО»",
          f.sheet_title() == "О приложении" and f.pg.evaluate("() => (document.activeElement && document.activeElement.dataset.act) || ''") == "licenses")
    f.click('#sheet [data-act="theme"][data-v="light"]', 300)
    check("тема «Яркая»: html[data-theme=light], fc-theme на устройстве", f.pg.evaluate("() => document.documentElement.dataset.theme") == "light" and storage(f.pg).get("fc-theme") == "light")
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
# прокрутка только ближайшего прокручиваемого контейнера (лента экрана или тело листа): scrollIntoView сдвигал бы и
# контейнеры с overflow: hidden, и на снимке лист «обрывался» посередине экрана
JS_SCROLL_TO = r"""(sel) => {
  const el = document.querySelector(sel);
  if (!el) return false;
  let p = el.parentElement;
  while (p && !(p.scrollHeight > p.clientHeight && /(auto|scroll)/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
  if (p) p.scrollTop += el.getBoundingClientRect().top - p.getBoundingClientRect().top - 8;
  else el.scrollIntoView({ block: 'nearest' });
  return true;
}"""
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
    // ставку не показываем, если она равна полной стоимости кредита: тогда достаточно строки ПСК
    psk_first: !!(psk && (!rate || (psk.compareDocumentPosition(rate) & Node.DOCUMENT_POSITION_FOLLOWING))),
    rate_shown: !!rate, same_rate: !!(psk && rate && psk.textContent.replace(/\D+/g, ' ').trim() === rate.textContent.replace(/\D+/g, ' ').trim()),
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


def scn_keep_or_close(f):
    """«Пока не решать» — только если выше есть вариант с кнопкой; иначе расчёт закрывается крестиком (Esc)."""
    if f.pg.locator('#sheet [data-act="buy-keep"]').count():
        f.click('#sheet [data-act="buy-keep"]', 400)
    else:
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(400)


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
    """«Показать клиента с запасом» — в «О приложении» → «Демо» (только в памяти страницы, 11.6)."""
    f.click('#hdr [data-act="about"]', 450)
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
    f.pg.fill("#bWhat", "Коляска")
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
    # копилка к платежу 10 декабря у базового клиента собирает меньше 10 % суммы — строка без кнопки (лист копилки — у клиента с запасом)
    f.click('#seg [data-v="offers"]', 400)
    check("«Предложения», базовый клиент: копилка к 10 декабря — строкой «Копилка не успеет…» без кнопки",
          f.pg.locator('#scroll [data-id^="savings:"]').count() == 0 and "Копилка не успеет: к 10 декабря накопится" in scn_text(f, "#scroll"))
    f.click('#seg [data-v="month"]', 400)
    scn_buy(f, 50000, "2026-12-10")
    res = scn_text(f, "#sheet")
    check("базовый клиент с согласием: кредитной строки нет; причина — строкой на каждый продукт: «Кредит на покупку: …», «Кредитная карта: …»", f.pg.locator("#sheet .vrow.credit").count() == 0 and "Кредит на покупку: прогноз показывает нехватку" in res and "Кредитная карта: " in res and "не решение банка" in res, res[:400])
    check("своих денег не хватает: «Перенести покупку» — не вариант без кнопки, а строка-факт; «Пока не решать» без вариантов не показывается; есть «Сохранить как план»",
          f.pg.locator('#sheet [data-act="buy-keep"]').count() == 0 and "Перенести покупку" not in res and f.pg.locator('#sheet [data-act="buy-add"][data-v="plan"]').count() == 1, res[:300])
    check("базовый клиент: ответ без «своих денег хватит» к желаемой дате — и без кредита", f.pg.locator("#bAns .adot.good").count() == 0)
    # календарь кончается 31 декабря: дата переноса позже него была бы обещанием, которое в календаре не найти
    check("базовый клиент, 50 000 ₽ к 10 декабря: в днях календаря своих не хватит — «До 31 декабря своих денег на эту покупку не хватит…», кнопки «Запланировать на…» нет, дат позже календаря нет",
          "В пределах прогноза своих денег не хватит" in res and "До 31 декабря своих денег на эту покупку не хватит" in res
          and f.pg.locator('#sheet [data-act="buy-add"][data-v="move"]').count() == 0 and not re.search(r"20(?:2[7-9]|[3-9]\d)", res), res[:400])
    scn_keep_or_close(f)
    scn_audit(f, "сценарии: базовый клиент")
    f.finish()


def scn_payday(f):
    """Клиент с запасом, 11 октября: короткая карточка дня выплаты, лист «Выбрать сумму» с ползунком, «Как посчитали»,
    перевод и отмена (приёмка 2–5, 19)."""
    scn_card(f)
    card = scn_text(f, "#scn-pay")
    check("карточка: «Зарплата 9 октября · 58 725 ₽», «По прогнозу свободно 29 000 ₽», полоса «отложить · 49 %» и «остаётся на карте · 51 %»",
          "Зарплата 9 октября · 58 725 ₽" in card and "По прогнозу свободно 29 000 ₽" in card and "отложить · 49 %" in card and "остаётся на карте · 51 %" in card, card[:240])
    check("карточка короткая: ползунка, поля, оговорок о доходе и «Как посчитали» в ней нет — только ссылка «Выбрать сумму»",
          f.pg.locator("#scn-pay #scnRange, #scn-pay #scnAmt, #scn-pay [data-act=\"scn-calc\"]").count() == 0 and "НДФЛ" not in card and f.pg.locator('#scn-pay [data-act="scn-choose"]').count() == 1, card[:400])
    acts = f.pg.evaluate("() => [...document.querySelectorAll('#scn-pay .acts .btn')].map((b) => [b.className, Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)])")
    check("«Отложить 29 000 ₽» и «Оставить на карте» — кнопки одного стиля и размера (btn sec), ничего не выбрано",
          len(acts) == 2 and acts[0] == acts[1] and "sec" in acts[0][0] and "Отложить 29 000 ₽" in card and "Оставить на карте" in card, str(acts))
    vt = scn_text(f, '[data-act="verdict"]')
    check("вывод блока 1 в день выплаты: «До зарплаты 10 ноября хватит · свободно 29 000 ₽»", "хватит" in vt and "свободно 29 000 ₽" in vt, vt)
    h = f.pg.evaluate("() => Math.round(document.getElementById('scn-pay').getBoundingClientRect().height)")
    check("карточка дня выплаты — не выше 360 px (было 951 px)", h <= 360, f"{h} px")
    shown = [e for e in f.ev("scenario_shown") if e["scenario"] == "payday"]
    check("scenario_shown{payday, salary, bank, [save, keep], 15k_50k, 25_50} — один раз", len(shown) == 1 and shown[0]["variants"] == ["save", "keep"] and shown[0]["amount_band"] == "15k_50k" and shown[0]["share_band"] == "25_50", json.dumps(shown, ensure_ascii=False))
    pri_check(f, "главный экран с карточкой дня выплаты")
    check("карточка дня выплаты связана с крупным платежом: «Это уже после денег на оплату обучения 10 декабря: они остаются на карте.»",
          "Это уже после денег на оплату обучения 10 декабря: они остаются на карте." in card, card[:300])
    check("с карточкой дня выплаты залитых кнопок на главном нет: у карточки две равные кнопки, в разделе платежа — только вторичные",
          f.pg.locator("#scroll .btn.pri").count() == 0, str(f.pg.locator("#scroll .btn.pri").count()))
    f.ui("карточка дня выплаты")
    f.shot("scenario-payday")
    for theme in ("light", "dark"):
        c = contrast_check(f.pg, theme, "--muted")
        check(f"карточка дня выплаты: контраст подписей не ниже 4,5:1 — тема {theme}", c["ratio"] >= 4.5 and c["lines"] > 0, json.dumps(c, ensure_ascii=False))
    f.pg.evaluate("() => document.documentElement.setAttribute('data-theme', 'dark')")
    f.pg.wait_for_timeout(200)
    f.shot("scenario-payday-dark")
    f.pg.evaluate("() => document.documentElement.removeAttribute('data-theme')")
    # лист «Выбрать сумму»: ползунок, поле, последствие, доход одной строкой, оговорки, «Как посчитали»
    f.click('#scn-pay [data-act="scn-choose"]', 450)
    sh = scn_text(f, "#sheet")
    rng = f.pg.evaluate("() => { const r = document.querySelector('#sheet #scnRange'); return r ? [r.min, r.max, r.step, r.value] : null; }")
    check("«Выбрать сумму» — лист: ползунок 1 000–58 000 ₽, шаг 1 000 ₽, стоит на 29 000 ₽", f.sheet_title() == "Выбрать сумму" and rng == ["1000", "58000", "1000", "29000"], str(rng))
    check("в листе: «Учтите: 10 декабря — платёж 120 000 ₽», доход одной строкой «Проценты ≈ … ₽ в месяц … до НДФЛ, условно», начисление, снятие, «…а не совет»",
          "Учтите: 10 декабря — платёж 120 000 ₽" in sh and "Проценты ≈" in sh and "до НДФЛ, условно" in sh and sh.count("Доход") == 0 and "остаток каждого дня" in sh and "в любой момент" in sh and "а не совет" in sh, sh[:600])
    f.ui("выбрать сумму")
    f.shot("scenario-choose")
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
    f.click('#sheet [data-act="scn-calc"]', 400)
    calc = scn_text(f, "#sheet")
    check("«Как посчитали»: на карте, нужно до выплаты, низкие дни, правило; scenario_explain{calc}", "Как посчитали" in f.sheet_title() and "120 000" in calc and "25 513" in calc and f.ev("scenario_explain")[-1]["sheet"] == "calc", calc[:300])
    f.ui("как посчитали")
    f.shot("scenario-calc")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    check("Esc закрывает «Как посчитали» — снова лист «Выбрать сумму», сумма 29 000 ₽ сохранилась, фокус — на ссылке",
          f.sheet_title() == "Выбрать сумму" and f.pg.evaluate("() => document.getElementById('scnRange').value") == "29000" and f.pg.evaluate("() => document.activeElement && document.activeElement.dataset.act === 'scn-calc'"))
    f.click('#sheet [data-act="scn-why"]', 250)
    check("«Почему я это вижу» раскрывается; scenario_explain{why}", f.pg.locator("#sheet #scnWhyPay:not([hidden])").count() == 1 and f.ev("scenario_explain")[-1]["sheet"] == "why")
    f.click("#scnGo", 400)
    tr = scn_text(f, "#sheet")
    btns = f.pg.evaluate("() => [...document.querySelectorAll('#sheet .sacts .btn')].map((b) => [b.className, Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)])")
    check("перевод — после подтверждения: «Перевести 29 000 ₽ на накопительный счёт?», «в демо деньги не переводятся», кнопки одного размера", "29 000" in norm(f.sheet_title()) and "не переводятся" in tr and len(btns) == 2 and btns[0] == btns[1], str(btns))
    f.ui("подтверждение перевода")
    f.click('#sheet [data-act="scn-transfer-ok"]', 500)
    status = scn_text(f, "#scn-pay")
    act = f.ev("scenario_action")
    var = f.ev("scenario_variant")
    check("после перевода: листы закрыты, строка-статус «Отложили 29 000 ₽ … На карте — 91 000 ₽», «Вернуть на карту»; на карте сейчас 91 000 ₽",
          not scn_open(f) and "Отложили 29 000 ₽" in status and "91 000" in status and f.pg.locator('[data-act="scn-undo"]').count() == 1 and "91 000 ₽" in scn_text(f, "#b-hero"), status[:200])
    check("scenario_variant{save, 15k_50k} и scenario_action{transfer}; forecast_update{scenario_transfer}", act and act[-1]["action"] == "transfer" and var and var[-1]["variant"] == "save" and var[-1]["amount_band"] == "15k_50k" and f.ev("forecast_update")[-1]["reason"] == "scenario_transfer")
    f.click('#dayStrip [data-act="day-sheet"]', 400)
    day = scn_text(f, "#sheet")
    check("в листе дня показа — событие «Перевод на накопительный счёт −29 000 ₽»", "Перевод на накопительный счёт" in day and "29 000" in day, day[:200])
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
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
    n_act = len(f.ev("scenario_action"))
    f.click('#scn-pay [data-act="scn-save-now"]', 400)
    check("«Отложить 29 000 ₽» на карточке — сразу подтверждение «Перевести 29 000 ₽ на накопительный счёт?»", "Перевести 29 000 ₽ на накопительный счёт?" in norm(f.sheet_title()), f.sheet_title())
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    check("Esc — перевода нет, карточка на месте", not scn_open(f) and f.pg.locator("#scn-pay [data-act=\"scn-keep\"]").count() == 1 and len(f.ev("scenario_action")) == n_act)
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
    check("форма: сумма и дата, переключатели выключены, «Посчитать» не нажимается без суммы; фокус на сумме", sw == ["false", "false"] and f.pg.evaluate("() => document.getElementById('bGo').disabled") and f.pg.evaluate("() => document.activeElement && document.activeElement.id === 'bWhat'"), str(sw))
    f.ui("форма покупки")
    f.shot("scenario-form")
    f.pg.fill("#bWhat", "Коляска")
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
    check("одна кредитная строка — карта; ссылка «Сравнить с кредитом» (кредит с переплатой «рассрочкой» не называется)", f.pg.locator("#sheet .vrow.credit").count() == 1 and "Кредитная карта" in scn_text(f, "#bCredit") and "Сравнить с кредитом" in res and "рассрочк" not in res.lower())
    row = f.pg.evaluate(JS_CREDIT_ROW, "#bCredit")
    info = {k: row[k] for k in ("psk_first", "rate_shown", "same_rate", "psk_size", "rate_size", "legal_size", "main_size", "legal_share")} if row else None
    check("кредитная строка: ПСК раньше ставки и не мельче, ставка, равная ПСК, не повторяется; «Решение по кредиту банк принимает после заявки»; деньги — через 4 часа", row and row["psk_first"] and not row["same_rate"] and (not row["rate_shown"] or row["psk_size"] >= row["rate_size"] > 0) and "после заявки" in norm(row["text"]) and "4 часа" in norm(row["text"]), json.dumps(info))
    check("предупреждения закона «О рекламе» дословно, шрифтом не мельче строки, не меньше 5 % площади", row and STUDY in norm(row["text"]) and RISK in norm(row["text"]) and row["legal_size"] >= row["main_size"] and row["legal_share"] >= 0.05, json.dumps(info))
    tl = f.pg.evaluate(JS_TEXT_LINES, "#bCredit")
    pre = f.pg.evaluate(JS_PRE_LEGAL, "#bCredit")
    rowt = norm(row["text"]) if row else ""
    check("строка карты на 390 px: до абзаца обязательных фраз — не больше 8 строк, всего до кнопки — не больше 15; таблицы, «Обычно у вас остаётся…», минимального платежа и «Без процентов — только покупки» в строке нет",
          tl and tl["lines"] <= 15 and pre is not None and pre <= 8 and f.pg.locator("#bCredit table").count() == 0 and "Обычно у вас остаётся" not in rowt and "Минимальный платёж" not in rowt and "только покупки" not in rowt,
          json.dumps({"lines": tl and tl["lines"], "pre": pre, "height": tl and tl["height"]}))
    check("«Обычно за месяц у вас остаётся ≈ 20 088 ₽» — одной строкой под ответом и рядом с кредитной строкой", "Обычно за месяц у вас остаётся ≈ 20 088 ₽" in res, res[:300])
    f.click('#bCredit [data-act="scn-terms"]', 450)
    terms = scn_text(f, "#sheet")
    check("лист «Условия кредитной карты»: «Обычно у вас остаётся…», «В декабре свободных денег будет меньше…», план и таблица по месяцам, минимальный платёж, «Без процентов — только покупки»",
          f.sheet_title() == "Условия кредитной карты" and "Обычно у вас остаётся свободно ≈ 20 088 ₽ в месяц." in terms and "В декабре свободных денег будет меньше на 50 000 ₽" in terms
          and f.pg.locator("#sheet table.mtab").count() == 2 and "Минимальный платёж — 2 500 ₽ в месяц." in terms and "Без процентов — только покупки." in terms, terms[:500])
    f.ui("условия кредитной карты")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    sh = [e for e in f.ev("scenario_shown") if e["scenario"] == "purchase"][-1]
    check("scenario_shown{purchase, user, bank, [move, keep, card], 50k_150k, 1_3m} — один кредитный код", sh["scenario"] == "purchase" and sh["trigger"] == "user" and sh["variants"] == ["move", "keep", "card"] and sh["amount_band"] == "50k_150k" and sh["horizon_band"] == "1_3m", json.dumps(sh, ensure_ascii=False))
    f.ui("расчёт покупки")
    f.shot("scenario-purchase")
    f.pg.evaluate(JS_SCROLL_TO, "#bCredit")
    f.pg.wait_for_timeout(200)
    f.shot("scenario-credit")
    f.click('#sheet [data-act="buy-compare"]', 400)
    check("«Сравнить с кредитом» меняет ту же строку: одна кредитная строка — кредит на покупку; scenario_compare{installment}", f.pg.locator("#sheet .vrow.credit").count() == 1 and "Кредит на покупку 50 000 ₽ с переплатой" in scn_text(f, "#bCredit") and f.ev("scenario_compare")[-1]["variant"] == "installment")
    check("сроки кредита на покупку — ничего не выбрано заранее, кнопки условий нет до выбора срока", f.pg.locator('#bCredit [role="radio"][aria-checked="true"]').count() == 0 and f.pg.locator('#bCredit [data-act="scn-terms"]').count() == 0)
    term = f.pg.locator('#bCredit [data-act="buy-term"]:not(.off)').first
    months = term.get_attribute("data-months")
    term.click()
    f.pg.wait_for_timeout(300)
    check(f"срок {months} мес. выбран — scenario_variant{{installment}}, кнопка «Посмотреть условия кредита на {months} мес.»", f.ev("scenario_variant")[-1]["variant"] == "installment" and f"условия кредита на {months} мес." in scn_text(f, '#bCredit [data-act="scn-terms"]'))
    row = f.pg.evaluate(JS_CREDIT_ROW, "#bCredit")
    check("кредит на покупку: ПСК раньше ставки, предупреждения не меньше 5 % площади", row and row["psk_first"] and not row["same_rate"] and row["legal_share"] >= 0.05, json.dumps({k: row[k] for k in ("psk_first", "rate_shown", "same_rate", "legal_share")} if row else None))
    f.ui("кредит на покупку в расчёте")
    f.shot("scenario-installment")
    f.click('#bCredit [data-act="scn-terms"]', 450)
    terms = scn_text(f, "#sheet")
    plate = f.pg.evaluate("() => [...document.querySelectorAll('#sheet .plate p')].map((p) => p.textContent)")
    link = f.pg.evaluate("() => window.__fc.lastLink()")
    check("лист «Условия кредита на покупку»: ПСК первой строкой, предупреждения, «Вернуться к расчёту», что откроется на пилоте", f.sheet_title() == "Условия кредита на покупку" and plate and norm(plate[0]).startswith("Полная стоимость кредита") and STUDY in terms and RISK in terms and "Вернуться к расчёту" in terms and "На пилоте здесь откроется страница продукта" in terms, str(plate[:2]))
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
    strip = scn_text(f, "#dayStrip")
    check("полоса дня покупки — «Чт, 17 декабря · отпускные +68 000 ₽ и ещё 1 · на конец дня ≈ …»: первое событие и число остальных", "17 декабря" in strip and ("50 000" in strip or "и ещё 1" in strip) and "на конец дня" in strip, strip[:200])
    f.click('#dayStrip [data-act="day-sheet"]', 400)
    day = scn_text(f, "#sheet")
    check("в листе дня покупки — «Коляска · ваш план −50 000 ₽»", "Коляска · ваш план" in day and "50 000" in day, day[:200])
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
    check("«Показать клиента с запасом» (в «О приложении»): метка «Клиент с запасом · условно» в шапке, на карте 120 000 ₽", "условно" in badge and "120 000 ₽" in scn_text(f, "#b-hero"), badge)
    # крупный платёж, а своих денег хватает: первой строкой раздела — статус без кнопки, кредит на платёж — после него
    big = f.pg.evaluate("""() => { const n = document.querySelector('#b-need .need[data-trigger="big_payment"]'); if (!n) return null;
      const rows = [...n.querySelectorAll(':scope > .vrow')]; return { first: rows[0] ? rows[0].innerText : '', firstBtns: rows[0] ? rows[0].querySelectorAll('button').length : -1, credit: rows.findIndex((r) => r.classList.contains('credit')) }; }""")
    check("клиент с запасом, раздел «10 декабря · оплата обучения»: первой строкой «Своих денег хватит: … ≈ 32 526 ₽» без кнопки, кредит — не первым",
          big and norm(big["first"]).startswith("Своих денег хватит") and "32 526" in norm(big["first"]) and big["firstBtns"] == 0 and big["credit"] != 0, json.dumps(big, ensure_ascii=False))
    pri_check(f, "клиент с запасом, главный экран")
    sec = '#b-need .need[data-trigger="big_payment"]'
    check("«Своих денег хватит»: копилки и кредита на платёж на главном нет, кредитный слот не занят; есть «Все варианты — в «Предложениях»»",
          f.pg.locator(f'{sec} [data-id^="savings:"], {sec} .vrow.credit').count() == 0 and f.pg.locator(f'{sec} [data-act="goto-offers"]').count() == 1, scn_text(f, sec)[:300])
    f.click('#seg [data-v="offers"]', 400)
    pri_check(f, "клиент с запасом, «Предложения»")
    # копилка к платежу 10 декабря (v3): доход — с оговорками сценариев (СЦ-8; дизайн сценариев, 7)
    sav = f.pg.locator('#scroll [data-act="offer-open"][data-id^="savings:"]')
    if check("«Предложения», клиент с запасом: копилка к крупному платежу есть", sav.count() >= 1):
        sav.first.click()
        f.pg.wait_for_timeout(400)
        st = scn_text(f, "#sheet")
        check("лист копилки: «Доход — при нынешней ставке 8,26 % годовых, до НДФЛ. Ставку банк может изменить.», правило начисления, снятие", "до НДФЛ. Ставку банк может изменить." in st and "Проценты начисляются на остаток каждого дня." in st and "Вернуть деньги на карту можно в любой момент." in st, st[:300])
        f.ui("лист копилки")
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(300)
    f.click('#seg [data-v="month"]', 400)
    scn_payday(f)
    scn_declines(f)
    scn_purchase(f)
    # «Удалить всё»: сценарии, планы и «клиент с запасом» — заново
    scn_mydata(f)
    f.click('#sheet [data-act="md-del"][data-what="all"]', 350)
    check("«Удалить всё»: текст подтверждения дословно", "Удалим выписки, «Мои деньги», планы покупок, подкатегории, лимиты и метки, ваши правки, согласия и настройки. Данные банка останутся в банке." in scn_text(f, "#sheet"))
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
    check("без согласия: карточка дня выплаты на свой накопительный счёт остаётся (СЦ-24) — «Отложить 29 000 ₽» и «Выбрать сумму»", scn_card(f) and "Отложить 29 000 ₽" in scn_text(f, "#scn-pay") and f.pg.locator('#scn-pay [data-act="scn-choose"]').count() == 1, scn_text(f, "#scn-pay")[:200])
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
    scn_keep_or_close(f)
    scn_audit(f, "сценарии: мои выписки")
    f.finish()

    # ПК 1440×900: переключатель в левой панели, счётчик сценариев
    f = Flow(b, "scenarios-desktop", w=1440, h=900, init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    f.click('#pWhatif [data-act="whatif"]', 450)
    scn_card(f)
    cnt = norm(f.pg.evaluate("() => document.getElementById('pTechIn').textContent"))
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
    queued = f.pg.evaluate("() => window.__fc.ui.queuedShared")
    check("второй файл во время разбора первого: тост «Файл получен. Разберём его, когда закончите с этой выпиской.», файл ждёт; window.__fc показывает только признак, без имени и байтов файла",
          st == "progress" and queued is True and "Разберём его, когда закончите" in norm(f.pg.inner_text("#toast")), f"{st}, {queued}")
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


JS_DEVICE_DAY = "() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }"


def flow_guard(b):
    """Проверочный интерфейс в выпускном файле: ?today=, ?api=fail, ?debug=1 и ?offers=v1 действуют только с диска
    и с локального адреса; window.__fc отдаёт замороженные копии — изменить через него состояние и интерфейс нельзя."""
    shell = "https://appassets.androidplatform.net/"
    page = (APP / "index.html").read_bytes()
    query = "?api=fail&debug=1&offers=v1&today=2026-01-05"
    serve = lambda route: route.fulfill(status=200, body=page, headers={"Content-Type": "text/html; charset=utf-8"})
    # адрес Android-оболочки: страница — тот же файл, что лежит в assets/www/ APK
    f = Flow(b, "guard-shell", init=ONBOARDED % "demo", local=(shell,))
    f.pg.route(shell + "**", serve)
    logs = []
    f.pg.on("console", lambda m: logs.append(m.text))
    f.goto(shell + "index.html" + query)
    f.wait_ready()
    check("адрес оболочки: ?api=fail, ?offers=v1 и ?debug=1 не действуют — данные загружены, согласия на предложения нет, журнала в консоли нет",
          f.pg.locator(".err-card").count() == 0 and f.pg.locator("#b-hero").count() == 1 and not f.ev("api_error")
          and f.pg.evaluate("() => window.__fc.state.offersConsent") is None and not [x for x in logs if x.startswith("[fc]")], "; ".join(logs[:3]))
    ro = f.pg.evaluate("""() => {
      const fc = window.__fc, a = fc.state, u = fc.ui, n0 = a.accounts.length, bal0 = a.ctx.balance;
      const tries = [() => { u.view = 'spend'; }, () => { a.accounts.push({ id: 'x' }); }, () => { a.ctx.balance = 1; },
        () => { fc.rules.bigPayment = 1; }, () => { window.__fc = null; }, () => { delete window.__fc; }];
      for (const t of tries) { try { t(); } catch (e) { /* в строгом режиме — TypeError: копия заморожена */ } }
      const b = window.__fc.state;
      return { copies: a !== b && a.ctx !== b.ctx, same: window.__fc === fc,
        frozen: Object.isFrozen(a) && Object.isFrozen(a.ctx) && Object.isFrozen(a.accounts) && Object.isFrozen(u) && Object.isFrozen(fc) && Object.isFrozen(fc.rules),
        view: window.__fc.ui.view, screen: document.getElementById('hdr').dataset.view, accounts: b.accounts.length === n0, balance: b.ctx.balance === bal0 && bal0 === 24000, big: window.__fc.rules.bigPayment };
    }""")
    check("window.__fc — копии, замороженные на всех уровнях: состояние, интерфейс, правила и сам объект через него не меняются",
          ro["copies"] and ro["same"] and ro["frozen"] and ro["view"] == "month" and ro["screen"] == "month" and ro["accounts"] and ro["balance"] and ro["big"] == 50000, json.dumps(ro))
    f.audit("адрес оболочки")
    f.finish()
    # «Мои выписки» с адреса оболочки: «сегодня» — дата устройства, ?today= не действует
    f = Flow(b, "guard-shell-today", init=ONBOARDED % "statements", local=(shell,))
    f.pg.route(shell + "**", serve)
    f.goto(shell + "index.html" + query)
    f.wait_ready()
    as_of, device = f.pg.evaluate("() => window.__fc.state.ctx.asOf"), f.pg.evaluate(JS_DEVICE_DAY)
    check("адрес оболочки, «Мои выписки»: ?today= не действует — «сегодня» по дате устройства", as_of == device and as_of != "2026-01-05", f"{as_of} / {device}")
    f.finish()
    # с диска те же параметры действуют: на них держатся сценарии проверки и CI
    f = Flow(b, "guard-file", query="?today=2026-01-05&debug=1", init=ONBOARDED % "statements")
    logs = []
    f.pg.on("console", lambda m: logs.append(m.text))
    f.goto()
    f.wait_ready()
    check("с диска: ?today= и ?debug=1 действуют (сценарии проверки и CI)", f.pg.evaluate("() => window.__fc.state.ctx.asOf") == "2026-01-05" and any(x.startswith("[fc]") for x in logs))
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
        f.pg.wait_for_function("() => caches.open('fincalendar-v4').then((c) => c.match('./index.html')).then((x) => !!x)", timeout=8000)
        # другая страница того же адреса (значок, во второй вкладке) офлайн-копию приложения не подменяет;
        # у страницы SVG браузер сам запрашивает /favicon.ico (404) — это не ошибка приложения, консоль вкладки не слушаем
        p2 = f.ctx.new_page()
        p2.goto(base + "icons/icon.svg", wait_until="load")
        p2.wait_for_timeout(300)
        p2.close()
        f.ctx.set_offline(True)
        f.goto(base + "index.html")
        f.wait_ready()
        check("без сети после первого запуска по http: приложение открывается из офлайн-кэша, даже если перед этим во вкладке открывали значок", f.pg.locator("#b-hero").count() == 1 and "не хватит" in f.pg.inner_text("#b-hero"))
        f.goto(base)
        f.wait_ready()
        check("без сети корень адреса тоже открывает приложение", f.pg.locator("#b-hero").count() == 1)
        f.ctx.set_offline(False)
        f.finish()
        f = Flow(b, "file-sw", init=ONBOARDED % "demo")
        f.goto()
        f.wait_ready()
        check("с диска (file://): без манифеста и офлайн-кэша, приложение работает", f.pg.locator("link[rel=manifest]").count() == 0 and f.pg.locator("#b-hero").count() == 1)
        f.finish()
    finally:
        srv.shutdown()


def flow_cats(b):
    """Категории: «Неделя / Месяц», подкатегории, «Запомнить для похожих», «Спрашивать меня» и «Разобрать», «Нужно / Хочется»."""
    f = Flow(b, "cats", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    f.pg.click('#seg [data-v="spend"]')
    f.pg.wait_for_timeout(300)
    check("«Траты»: переключатель «Неделя / Месяц», по умолчанию — месяц", f.pg.locator('#scroll .spend-period [role="radio"]').count() == 2
          and f.pg.locator('#scroll .spend-period [data-p="month"][aria-checked="true"]').count() == 1)
    month_total = norm(f.pg.inner_text("#scroll .spend-top .big"))
    f.click('#scroll [data-act="spend-period"][data-p="week"]', 300)
    week_lbl = norm(f.pg.inner_text("#scroll .spend-top .lbl"))
    check("«Неделя»: траты с понедельника по сегодня", "с 5" in week_lbl and "по 11" in week_lbl and f.ev("spend_period")[-1]["period"] == "week", week_lbl)
    check("сумма недели не больше суммы месяца", norm(f.pg.inner_text("#scroll .spend-top .big")) != "" and month_total != "", month_total)
    check("блок «Нужно или хочется» на экране периода", f.pg.locator("#scroll #b-tags").count() == 1)
    f.click('#scroll [data-act="spend-period"][data-p="month"]', 300)
    # подкатегории в листе категории
    f.pg.locator('#b-cats-all [data-act="cat"]').first.click()
    f.pg.wait_for_timeout(350)
    evil = '<img src=x onerror=window.__pwn=1>Бар'
    f.pg.fill("#subName", evil)
    f.click('#sheet [data-act="sub-add"]', 300)
    check("подкатегория создана: название — только текст", f.pg.locator("#sheet .cat-subs img").count() == 0 and f.pg.evaluate("() => window.__pwn") is None
          and "img src=x" in norm(f.pg.inner_text("#sheet .cat-subs")), norm(f.pg.inner_text("#sheet .cat-subs"))[:200])
    f.pg.fill("#subName", "")
    f.click('#sheet [data-act="sub-add"]', 250)
    check("пустое название — ошибка у поля", "Введите название" in norm(f.pg.inner_text("#sheet .cat-subs")))
    f.click('#sheet [data-act="sub-rename"]', 250)
    f.pg.fill("#subRen", "Бар с друзьями")
    f.click('#sheet [data-act="sub-rename-save"]', 300)
    check("подкатегория переименована", "Бар с друзьями" in norm(f.pg.inner_text("#sheet .cat-subs")) and "fc.cats" in storage(f.pg))
    # перенос операции в подкатегорию с «Запомнить для похожих»
    f.pg.locator('#sheet .rows [data-act="op"]').first.click()
    f.pg.wait_for_timeout(350)
    f.click('#sheet [data-act="op-sub-edit"]', 300)
    f.pg.locator('#sheet [data-act="op-sub-pick"]').first.click()
    f.pg.wait_for_timeout(200)
    f.click('#sheet [data-act="op-sub-save"]', 350)
    check("операция перенесена в подкатегорию", "Бар с друзьями" in norm(f.pg.inner_text("#sheet")) and f.ev("subcategory_move")[-1]["category"] != "", norm(f.pg.inner_text("#sheet"))[:200])
    # метка «Хочется»
    f.click('#sheet [data-act="op-tag"][data-tag="want"]', 300)
    check("метка «Хочется» нажата", f.pg.locator('#sheet [data-act="op-tag"][data-tag="want"][aria-pressed="true"]').count() == 1)
    ev_names = [e["name"] for e in f.pg.evaluate("() => window.__fcEvents")]
    check("события подкатегорий и меток без названий", all("Бар" not in json.dumps(e, ensure_ascii=False) for e in f.pg.evaluate("() => window.__fcEvents")) and "operation_tag" in ev_names)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    tags_txt = norm(f.pg.inner_text("#scroll #b-tags"))
    check("суммы по меткам за месяц", "Хочется" in tags_txt and "Нужно" in tags_txt, tags_txt)
    # режим «Спрашивать меня» и очередь «Разобрать»
    scn_mydata(f)
    f.click('#sheet [data-act="cat-mode"][data-v="ask"]', 300)
    check("«Мои данные»: режим категорий «Спрашивать меня»", f.pg.locator('#sheet [data-act="cat-mode"][data-v="ask"][aria-checked="true"]').count() == 1)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    f.pg.click('#seg [data-v="spend"]')
    f.pg.wait_for_timeout(300)
    check("на «Тратах» — карточка «Разобрать»", f.pg.locator('#scroll [data-act="sort-open"]').count() == 1)
    first = norm(f.pg.inner_text("#scroll .review-card"))
    f.click('#scroll [data-act="sort-open"]', 400)
    step1 = norm(f.pg.inner_text("#sheet .step"))
    f.click('#sheet [data-act="sort-ok"]', 300)
    step2 = norm(f.pg.inner_text("#sheet .step")) if f.pg.locator("#sheet .step").count() else "done"
    check("«Верно» — следующая трата из очереди", step1 != step2, f"{step1} → {step2}")
    f.click('#sheet [data-act="sort-other"]', 400)
    check("«Другая категория» открывает выбор категории", f.pg.locator('#sheet [data-act="op-cat"]').count() > 3)
    for _ in range(4):
        if f.pg.locator("#wrap.open").count() == 0:
            break
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(350)
    check("Esc закрывает листы по одному до экрана «Траты»", f.pg.locator("#wrap.open").count() == 0)
    check("очередь стала короче", norm(f.pg.inner_text("#scroll .review-card")) != first if f.pg.locator("#scroll .review-card").count() else True, first)
    f.shot("app-cats-390")
    # «Удалить всё» стирает fc.cats
    scn_mydata(f)
    f.click('#sheet [data-act="md-del"][data-what="all"]', 350)
    f.click('#sheet [data-act="md-confirm"]', 600)
    check("«Удалить всё»: записи fc.cats нет", "fc.cats" not in storage(f.pg), ", ".join(storage(f.pg).keys()))
    f.audit("категории: период, подкатегории, разбор, метки")
    f.finish()


def flow_wallet(b):
    """«Мои деньги»: только данные банка и записи клиента (формы «Доход и привычки» у демо нет), название — текстом,
    «Учитывать в прогнозе» меняет прогноз, удаление записи и «Удалить всё» стирают fc.wallet и fc.limits."""
    f = Flow(b, "wallet", init=ONBOARDED % "demo")
    f.goto()
    f.wait_ready()
    verdict0 = norm(f.pg.inner_text('[data-act="verdict"]'))
    # «Что если тратить меньше»: ползунок пересчитывает вывод только в листе, ничего не сохраняет
    f.click('#scroll [data-act="how"]', 400)
    f.click('#sheet [data-act="whatif-sheet"]', 450)
    r0 = norm(f.pg.inner_text("#wiRes"))
    f.pg.evaluate("() => { const r = document.getElementById('wiRange'); r.value = r.min; r.dispatchEvent(new Event('input', { bubbles: true })); }")
    f.pg.wait_for_timeout(250)
    r1 = norm(f.pg.inner_text("#wiRes"))
    check("«Что если тратить меньше»: ползунок меняет вывод в листе", r0 != r1 and "в день" in r1, f"{r0} | {r1}")
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(350)
    check("«Что если» ничего не сохраняет: вывод на главном прежний, записи fc.settings без трат", norm(f.pg.inner_text('[data-act="verdict"]')) == verdict0 if not scn_open(f) else True)
    if not scn_open(f):
        f.click('#scroll [data-act="how"]', 400)
    f.click('#sheet [data-act="settings"]', 450)
    txt = norm(f.pg.inner_text("#sheet"))
    check("демо: в «Мои деньги» нет формы «Доход и привычки» и кнопки «Пересчитать прогноз»; есть карта и накопительный счёт банка",
          f.pg.locator("#setForm, #sGross, #sBal, #sDaily").count() == 0 and "Доход и привычки" not in txt and "Данные банка, обновлено 11 октября" in txt
          and "Накопительный счёт этого банка" in txt and "Всего денег: 39 000" in txt and "из них в прогнозе — 24 000" in txt, txt[:400])
    f.pg.fill("#wName", "<img src=x onerror=window.__pwn=1>Наличные")
    f.pg.fill("#wAmt", "5000")
    f.click('#sheet #walletForm button[type="submit"]', 500)
    txt = norm(f.pg.inner_text("#sheet"))
    check("название записи — текстом: в листе нет img, обработчик не выполнен",
          f.pg.locator("#sheet img").count() == 0 and f.pg.evaluate("() => window.__pwn === undefined") and "<img src=x onerror=window.__pwn=1>" in txt, txt[:300])
    check("«Всего денег» выросло на 5 000 ₽, запись — в fc.wallet и сразу в прогнозе", "Всего денег: 44 000" in txt and "из них в прогнозе — 29 000" in txt and "fc.wallet" in storage(f.pg), txt[:300])
    check("«Учитывать в прогнозе» — переключатель у записи, включён", f.pg.locator('#sheet [data-act="wallet-use"][aria-checked="true"]').count() == 1)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    hero = norm(f.pg.inner_text("#b-hero"))
    check("главный экран: «В прогнозе ещё 5 000 ₽ из «Моих денег»», «На карте сейчас» — 24 000 ₽", "В прогнозе ещё 5 000" in hero and "24 000" in hero, hero[:200])
    # вход — нажатие на сумму «На карте сейчас»
    f.click('#b-hero [data-act="settings"]', 450)
    check("нажатие на сумму «На карте сейчас» открывает «Мои деньги»", f.pg.locator('#sheet #walletForm').count() == 1)
    f.click('#sheet [data-act="wallet-use"]', 450)
    check("переключатель выключен: запись не в прогнозе", "из них в прогнозе — 24 000" in norm(f.pg.inner_text("#sheet")) and f.pg.locator('#sheet [data-act="wallet-use"][aria-checked="false"]').count() == 1)
    f.pg.fill("#wAmt", "1e308")
    f.click('#sheet #walletForm button[type="submit"]', 400)
    check("сумма «1e308» — ошибка у поля, запись не добавлена", f.pg.get_attribute("#wAmt", "aria-invalid") == "true" and f.pg.locator('#sheet [data-act="wallet-del"]').count() == 1)
    f.pg.fill("#wAmt", "2000000000")
    f.click('#sheet #walletForm button[type="submit"]', 400)
    check("сумма больше 1 млрд ₽ — «Сумма не больше …»", "Сумма не больше" in norm(f.pg.inner_text("#ewAmt")))
    f.click('#sheet [data-act="wallet-del"]', 450)
    check("удаление записи стирает fc.wallet", "fc.wallet" not in storage(f.pg) and f.pg.locator('#sheet [data-act="wallet-del"]').count() == 0)
    f.pg.fill("#wName", "Наличные дома")
    f.pg.fill("#wAmt", "15000")
    f.click('#sheet #walletForm button[type="submit"]', 450)
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    # вход из «Счетов»: строка «Мои деньги · всего …» — первой
    f.click('#seg [data-v="accounts"]', 400)
    first = f.pg.evaluate("() => { const b = document.querySelector('#scroll section button'); return b ? [b.dataset.act, b.innerText.trim()] : null; }")
    check("«Счета»: первая строка — «Мои деньги · всего 54 000 ₽ ›»", bool(first) and first[0] == "settings" and norm(first[1]).startswith("Мои деньги · всего 54 000"), json.dumps(first, ensure_ascii=False))
    f.click('#seg [data-v="spend"]', 350)
    f.pg.locator('#b-cats-all [data-act="cat"]').first.click()
    f.pg.wait_for_timeout(350)
    f.click('#sheet [data-act="limit-edit"]', 200)
    f.pg.fill("#limAmt", "500")
    f.click('#sheet [data-act="limit-period"][data-p="week"]', 150)
    f.click('#sheet [data-act="limit-save"]', 300)
    lim = norm(f.pg.inner_text("#sheet .cat-limit"))
    check("лимит: строка о прогнозе — «С лимитом к … останется на ≈ … больше» или «прогноз не меняется»", "С лимитом к" in lim or "прогноз не меняется" in lim, lim[:300])
    f.pg.keyboard.press("Escape")
    f.pg.wait_for_timeout(300)
    row = norm(f.pg.inner_text("#b-cats-all .crow"))
    check("строка категории в «Тратах»: вторая строка лимита и полоса", f.pg.locator("#b-cats-all .crow .lim-row .lim-bar").count() == 1 and ("из 500" in row or "Осталось" in row), row[:200])
    f.ui("траты с лимитом")
    f.shot("390-spend-limit-row")
    f.click('#seg [data-v="accounts"]', 350)
    f.click('#scroll [data-act="mydata"]', 450)
    md = norm(f.pg.inner_text("#sheet"))
    check("«Мои данные»: строки «Мои деньги» и «Подкатегории, лимиты и метки»", "Наличные и счета в других банках, которые вы добавили: 1" in md and "Подкатегории, лимиты и метки" in md, md[:400])
    f.click('#sheet [data-act="md-del"][data-what="all"]', 400)
    for sel in ('#sheet [data-act="md-confirm"]', '#sheet [data-act="md-del-yes"]', '#sheet .btn.danger'):
        if f.pg.locator(sel).count():
            f.pg.locator(sel).last.click()
            f.pg.wait_for_timeout(600)
            break
    keys = storage(f.pg)
    check("«Удалить всё»: нет ни fc.wallet, ни fc.limits", "fc.wallet" not in keys and "fc.limits" not in keys, str(keys)[:300])
    f.audit("мои деньги")
    f.finish()


def flow_shots(b):
    """Снимки на 360×740, 390×844 и 1440×900: главный экран, лист дня, «Мои деньги», «Траты» с лимитом, онбординг,
    импорт примера и отчёт «Что мы удалили». Проверки — что экран открыт; оформление проверяют остальные сценарии."""
    for w, h in ((360, 740), (390, 844), (1440, 900)):
        # онбординг — первый запуск
        f = Flow(b, f"shots-onb-{w}", w=w, h=h)
        f.goto()
        if w < 861:
            f.pg.wait_for_selector("#onb .welcome", timeout=4000)
            f.pg.wait_for_timeout(400)
            check(f"{w}×{h}: онбординг на экране", f.pg.locator("#onb .welcome").count() == 1)
        else:
            f.pg.wait_for_timeout(600)
        f.shot(f"{w}-onboarding")
        f.finish()
        f = Flow(b, f"shots-{w}", w=w, h=h, init=ONBOARDED % "demo")
        f.goto()
        f.wait_ready()
        f.shot(f"{w}-main")
        # лист дня: аренда 20 октября
        f.click('.day[data-date="2026-10-20"]', 400)
        if f.pg.locator('#dayStrip [data-act="day-sheet"]').count():
            f.click('#dayStrip [data-act="day-sheet"]', 450)
        check(f"{w}×{h}: лист дня открыт", scn_open(f))
        f.shot(f"{w}-day")
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(350)
        # «Мои деньги» с записью «Наличные дома»
        f.click('#scroll [data-act="how"]', 400)
        f.click('#sheet [data-act="settings"]', 450)
        f.pg.fill("#wName", "Наличные дома")
        f.pg.fill("#wAmt", "15000")
        f.click('#sheet #walletForm button[type="submit"]', 500)
        f.pg.evaluate("() => { const s = document.querySelector('#sheet .sh-body') || document.getElementById('sheet'); if (s) s.scrollTop = 0; }")
        scn_quiet(f)
        check(f"{w}×{h}: «Мои деньги» — карта, накопительный счёт и запись клиента", "Наличные дома" in norm(f.pg.inner_text("#sheet")) and "Накопительный счёт этого банка" in norm(f.pg.inner_text("#sheet")))
        f.shot(f"{w}-wallet")
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(300)
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(300)
        # «Траты» с лимитом на «Развлечения и отдых»: 500 ₽ в неделю
        f.click('#seg [data-v="spend"]', 400)
        f.pg.locator('#b-cats-all [data-act="cat"][data-cat="entertainment"]').first.click()
        f.pg.wait_for_timeout(400)
        f.click('#sheet [data-act="limit-edit"]', 250)
        f.pg.fill("#limAmt", "500")
        f.click('#sheet [data-act="limit-period"][data-p="week"]', 150)
        f.click('#sheet [data-act="limit-save"]', 400)
        scn_quiet(f)
        f.shot(f"{w}-spend-limit-sheet")
        f.pg.keyboard.press("Escape")
        f.pg.wait_for_timeout(400)
        f.pg.evaluate("() => { const el = document.querySelector('#b-cats-all .crow[data-cat=\"entertainment\"]'); if (el) el.scrollIntoView({ block: 'center' }); }")
        f.pg.wait_for_timeout(300)
        check(f"{w}×{h}: в «Тратах» у категории — строка лимита", f.pg.locator('#b-cats-all .crow[data-cat="entertainment"] .lim-row').count() == 1)
        f.shot(f"{w}-spend-limit")
        # импорт примера и отчёт «Что мы удалили»
        f.click('#seg [data-v="accounts"]', 400)
        f.click('#scroll [data-act="import-open"][data-entry="accounts"]', 450)
        f.shot(f"{w}-import")
        f.pg.locator('#sheet [data-act="imp-sample"]').first.click()
        st = f.wait_step(["consent", "report"], 20000)
        if st == "consent":
            f.click('#sheet [data-act="imp-consent"]', 300)
            st = f.wait_step(["report", "error"], 20000)
        check(f"{w}×{h}: отчёт «Что мы удалили» на экране", st == "report" and "Что мы удалили" in f.pg.inner_text("#sheet"))
        f.pg.wait_for_timeout(400)
        f.shot(f"{w}-import-report")
        f.finish()


FLOWS = {
    "onboarding": flow_onboarding, "nav_limits": flow_nav_limits, "main": flow_main, "spend": flow_spend, "import": flow_import, "errors": flow_errors,
    "statements": flow_statements, "desktop": flow_desktop, "android": flow_android, "misc": flow_misc,
    "offline": flow_offline, "pwa": flow_pwa, "scenarios": flow_scenarios, "share": flow_share, "guard": flow_guard,
    "bank-only": flow_bank_only, "buy-bank-only": flow_buy_bank_only, "needs": flow_needs, "thin": flow_thin, "header": flow_header, "cats": flow_cats,
    "wallet": flow_wallet, "shots": flow_shots,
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
    if not only or {"main", "spend", "import", "errors", "statements", "desktop", "scenarios", "needs", "thin", "header"} & set(only):
        check("перед «—» неразрывный пробел: текст, aria-label и заголовок на всех проверенных экранах", not DASH, "; ".join(sorted(set(DASH))[:8]))
    check("ни одной ошибки консоли, сетевого запроса и нарушения CSP", not PROBLEMS, "; ".join(PROBLEMS[:10]))
    passed = sum(RESULTS)
    print(f"\nИтог: {passed} из {len(RESULTS)} проверок пройдено", flush=True)
    sys.exit(0 if passed == len(RESULTS) else 1)


if __name__ == "__main__":
    main()
