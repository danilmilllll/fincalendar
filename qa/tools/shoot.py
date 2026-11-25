"""Скриншоты и автоматические проверки HTML Финкалендаря (headless Chrome через playwright).

Использует установленный в системе Google Chrome (channel="chrome"), браузеры playwright не скачиваются.

Примеры:
  python -X utf8 qa/tools/shoot.py app                  # app/index.html: qa/screenshots/app-390x844.png и app-1440x900.png
                                                        # (главный экран; --first-run — приветствие первого запуска)
  python -X utf8 qa/tools/shoot.py deck decks/project/index.html --name project [--pdf decks/project/deck.pdf]
  python -X utf8 qa/tools/shoot.py svg assets/mascot/finik-calm.svg --png out.png --size 400x440
(режим demo — прежнее имя режима app.)

Выводит JSON-отчёт: ошибки консоли, внешние запросы, нарушения CSP, загрузку шрифта Manrope, переполнения,
текст мельче 12 px и мелкие кнопки (для приложения на 390 px), переполнение карточек (для слайдов).
Приложение не делает ни одного сетевого запроса (шрифт встроен); презентациям разрешён только Google Fonts.
Код возврата 0 — даже при найденных проблемах (смотрите поля отчёта).
"""
import argparse, json, pathlib, sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
FONT_HOSTS = ("https://fonts.googleapis.com/", "https://fonts.gstatic.com/")  # только для презентаций
LOCAL_SCHEMES = ("file:", "data:", "blob:", "about:")

# Нарушения CSP собираются до запуска скриптов страницы (скрипт инициализации playwright CSP не подчиняется).
JS_CSP_LISTENER = """document.addEventListener('securitypolicyviolation', (e) => {
  (window.__cspViolations = window.__cspViolations || []).push(e.violatedDirective + ' ' + (e.blockedURI || ''));
});"""

# Приложение: подсказки первого запуска уже показаны (как у вернувшегося клиента), демо-клиент.
ONBOARDED = "if (!localStorage.getItem('fc.settings')) localStorage.setItem('fc.settings', JSON.stringify({ mode: 'demo', onboarded: true }));"

# Шрифт Manrope: начертания, загруженные документом (встроенный woff2 — data:, без сети).
JS_FONTS = r"""() => ({
  manrope: [...document.fonts].filter(f => f.family.replace(/['"]/g, '') === 'Manrope').map(f => f.status),
  check: document.fonts.check('700 16px Manrope') && document.fonts.check('400 14px Manrope'),
  // FcDot в стеке приложения — только знак «•» маски счёта из системного шрифта, его пропускаем
  used: getComputedStyle(document.body).fontFamily.split(',').map(f => f.replace(/['"]/g, '').trim()).filter(f => f !== 'FcDot')[0],
  csp: (document.querySelector('meta[http-equiv="Content-Security-Policy"]') || {}).content || '',
  violations: window.__cspViolations || []
})"""

# --- проверки, выполняемые внутри страницы ---------------------------------
JS_DEMO_CHECKS = r"""
(mobile) => {
  const out = {hscroll: null, small_text: [], small_targets: [], clipped: []};
  const de = document.documentElement;
  if (de.scrollWidth > innerWidth + 1) out.hscroll = {scrollWidth: de.scrollWidth, innerWidth};
  const vis = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity !== 0 &&
      r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; };
  const ownText = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
  const desc = el => (el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '')) + ' «' + (el.textContent || '').trim().slice(0, 40) + '»';
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el)) continue;
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    const cs = getComputedStyle(el);
    if (mobile && ownText(el) && parseFloat(cs.fontSize) < 12) out.small_text.push(desc(el) + ' ' + cs.fontSize);
    if (mobile && (el.matches('button, a[href], [role=button], input, select') )) {
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) out.small_targets.push(desc(el) + ` ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    // .vh — текст только для экранного диктора: он намеренно сжат до 1 px, это не обрезанный текст (как в app_flows.py)
    if (ownText(el) && !el.closest('.vh') && el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis')
      out.clipped.push(desc(el) + ` ${el.scrollWidth}>${el.clientWidth}`);
  }
  for (const k of ['small_text', 'small_targets', 'clipped']) out[k] = [...new Set(out[k])].slice(0, 60);
  return out;
}
"""

JS_SLIDE_CHECKS = r"""
(slide) => {
  const out = [];
  const sr = slide.getBoundingClientRect();
  const isCard = el => { const cs = getComputedStyle(el);
    const bg = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent';
    const img = cs.backgroundImage && cs.backgroundImage !== 'none';
    const border = parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0;
    return el !== slide && (bg || img || border) && getComputedStyle(el).position !== 'fixed'; };
  const ownText = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
  const desc = el => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '') + ' «' + el.textContent.trim().slice(0, 50) + '»';
  for (const el of slide.querySelectorAll('*')) {
    if (!ownText(el)) continue;
    const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    // реальная ширина текста: Range по содержимому
    const rg = document.createRange(); rg.selectNodeContents(el); const r = rg.getBoundingClientRect();
    if (r.width === 0) continue;
    const tol = 2 * (sr.width / 1920);
    if (r.right > sr.right + tol || r.bottom > sr.bottom + tol || r.left < sr.left - tol || r.top < sr.top - tol)
      out.push('за краем слайда: ' + desc(el));
    let p = el.parentElement; while (p && p !== slide && !isCard(p)) p = p.parentElement;
    if (p && p !== slide) { const pr = p.getBoundingClientRect();
      if (r.right > pr.right + tol || r.bottom > pr.bottom + tol || r.left < pr.left - tol || r.top < pr.top - tol)
        out.push('выходит за карточку: ' + desc(el) + ' ⊄ ' + desc(p).slice(0, 40)); }
  }
  return [...new Set(out)];
}
"""


def attach_listeners(page, log, allow=()):
    """allow — внешние адреса, которые разрешены (для презентаций — Google Fonts); приложению — ни одного."""
    page.on("console", lambda m: log["console"].append(f"{m.type}: {m.text}") if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: log["console"].append(f"pageerror: {e}"))
    page.on("request", lambda r: (not r.url.startswith(LOCAL_SCHEMES) and not (allow and r.url.startswith(allow))) and log["external"].append(r.url))


def url_of(path):
    return (ROOT / path).resolve().as_uri()


def shoot_app(args):
    outdir = ROOT / "qa" / "screenshots"; outdir.mkdir(parents=True, exist_ok=True)
    report = {"file": args.html, "viewports": {}}
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True)
        for w, h in ((390, 844), (1440, 900)):
            log = {"console": [], "external": []}
            pg = b.new_page(viewport={"width": w, "height": h}, device_scale_factor=1)
            pg.add_init_script(JS_CSP_LISTENER)
            if not args.first_run:  # снимок главного экрана, а не приветствия первого запуска
                pg.add_init_script(ONBOARDED)
            attach_listeners(pg, log)
            pg.goto(url_of(args.html)); pg.wait_for_timeout(args.wait)
            shot = outdir / f"{args.prefix}-{w}x{h}.png"; pg.screenshot(path=str(shot))
            checks = pg.evaluate(JS_DEMO_CHECKS, w < 768)
            fonts = pg.evaluate(JS_FONTS)
            report["viewports"][f"{w}x{h}"] = {"screenshot": str(shot.relative_to(ROOT)), **log, **checks,
                                              "font": {k: fonts[k] for k in ("manrope", "check", "used")}, "csp_violations": fonts["violations"]}
            pg.close()
        b.close()
    print(json.dumps(report, ensure_ascii=False, indent=1))


def shoot_deck(args):
    outdir = ROOT / "qa" / "screenshots" / "decks" / args.name; outdir.mkdir(parents=True, exist_ok=True)
    report = {"file": args.html, "slides": {}, "console": [], "external": []}
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True)
        for w, h in ((1920, 1080), (1280, 720)):
            log = {"console": [], "external": []}
            pg = b.new_page(viewport={"width": w, "height": h}, device_scale_factor=1)
            attach_listeners(pg, log, allow=FONT_HOSTS)
            pg.goto(url_of(args.html)); pg.wait_for_timeout(800)
            n = pg.evaluate("(window.deck && window.deck.count) || document.querySelectorAll('section.slide, .deck > section').length")
            report["count"] = n
            for i in range(1, n + 1):
                pg.evaluate("(i) => { if (window.deck && window.deck.go) window.deck.go(i - 1); else location.hash = '#' + i; }", i)
                pg.wait_for_timeout(args.wait)
                shot = outdir / f"{i:02d}-{w}.png"; pg.screenshot(path=str(shot))
                slide = pg.evaluate_handle("(i) => document.querySelector('section.slide.is-active') || document.querySelectorAll('section.slide, .deck > section')[i - 1]", i)
                probs = pg.evaluate(JS_SLIDE_CHECKS, slide)
                report["slides"].setdefault(str(i), {})[str(w)] = {"screenshot": str(shot.relative_to(ROOT)), "problems": probs}
            report["console"] += log["console"]; report["external"] += log["external"]
            pg.close()
        if args.pdf:
            pg = b.new_page(viewport={"width": 1920, "height": 1080})
            pg.goto(url_of(args.html)); pg.wait_for_timeout(800)
            pg.emulate_media(media="print")
            pg.pdf(path=str(ROOT / args.pdf), width="1920px", height="1080px", print_background=True, prefer_css_page_size=True)
            report["pdf"] = args.pdf
            pg.close()
        b.close()
    print(json.dumps(report, ensure_ascii=False, indent=1))


def shoot_svg(args):
    w, h = (int(x) for x in args.size.split("x"))
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True)
        pg = b.new_page(viewport={"width": w, "height": h}, device_scale_factor=args.scale)
        svg = (ROOT / args.html).read_text(encoding="utf-8")
        pg.set_content(f"<html><body style='margin:0;background:transparent'><div style='width:{w}px;height:{h}px'>{svg}</div></body></html>")
        pg.evaluate("() => { const s = document.querySelector('svg'); s.setAttribute('width', '100%'); s.setAttribute('height', '100%'); }")
        pg.wait_for_timeout(200)
        pg.screenshot(path=str(ROOT / args.png), omit_background=True)
        b.close()
    print(json.dumps({"svg": args.html, "png": args.png}, ensure_ascii=False))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["app", "demo", "deck", "svg"])
    ap.add_argument("html", nargs="?", default="app/index.html")
    ap.add_argument("--name", default="deck")
    ap.add_argument("--prefix", default="app")
    ap.add_argument("--pdf")
    ap.add_argument("--png")
    ap.add_argument("--size", default="400x440")
    ap.add_argument("--scale", type=float, default=2)
    ap.add_argument("--wait", type=int, default=2000)
    ap.add_argument("--first-run", action="store_true", help="приложение: снимок первого запуска (приветствие)")
    a = ap.parse_args()
    if a.mode == "deck" and a.wait == 2000:
        a.wait = 450
    {"app": shoot_app, "demo": shoot_app, "deck": shoot_deck, "svg": shoot_svg}[a.mode](a)
