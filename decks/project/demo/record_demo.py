"""Видео-демо MVP v3 Финкалендаря: запись в Chrome без окна по пути «Что посмотреть за 3 минуты».

Запуск из корня репозитория — одна команда пишет видео, обложку и кадры для проверки:
  python -X utf8 decks/project/demo/record_demo.py
Проверить готовое видео без новой записи (размер, длительность, воспроизведение и перемотка в Chrome, кадры):
  python -X utf8 decks/project/demo/record_demo.py --check

Нужны Python 3 с пакетом playwright и установленный Google Chrome (channel="chrome"); браузеры playwright, ffmpeg
и другие программы не нужны — ничего не скачивается.

Как устроено:
1. app/index.html открывается с диска как в первый раз, вид ПК 1440 × 900: левая панель и рамка телефона,
   демо-клиент, демо-дата 11 октября 2026. Шаги и селекторы — как в сценариях проверки интерфейса
   qa/tools/app_flows.py: знакомство и подсказки; вывод «хватит ли до выплаты», календарь и перенос аванса;
   «Мои деньги» (запись наличных); «Траты»: лимит на «Развлечения» и метка «Хочется»; «Планирую покупку» —
   коляска из панели «Что посмотреть за 3 минуты» (клиент с запасом); «Запросить выписку» → встроенный пример →
   отчёт «Что мы удалили»; «Назад» телефона закрывает отчёт, выписка не добавляется.
2. Подписи, заставки, рамка «смотрите сюда», кружок касания и значок «Назад» (нажатие системной кнопки телефона) —
   элементы, которые скрипт вставляет на страницу только на время записи (слой поверх страницы, pointer-events: none).
   Файлы приложения не меняются.
3. Кадры снимает сам Chrome (CDP Page.startScreencast), кодирует его встроенный видеокодер (WebCodecs, VP8, с
   заданным битрейтом); упаковку в WebM (кластеры, перемотка, метаданные цвета) делает этот скрипт.
4. Проверки записи: ни одной ошибки и предупреждения консоли, ни одного нарушения CSP; запросы страницы
   приложения — только file:, data: и blob: (воркер pdf.js в памяти), сетевых нет; размер — не больше 15 МБ,
   длительность — 60–120 с; видео открывается в Chrome и перематывается. Кадры каждой подписи —
   qa/screenshots/decks/demo-video/ (папка не хранится в git). Код возврата 1, если проверка не прошла.
5. Обложка — poster.png; длительность, размер и тайм-коды шагов скрипт пишет в README.md рядом.
"""
import argparse, base64, math, pathlib, re, shutil, struct, sys, tempfile, time

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[2]
APP_URL = (ROOT / "app" / "index.html").resolve().as_uri()
VIDEO = "fincalendar-demo.webm"
POSTER = "poster.png"
FRAMES = ROOT / "qa" / "screenshots" / "decks" / "demo-video"

W, H = 1440, 900
FPS = 25                    # частота кадров видео; кадры приходят чаще — берём последний в каждом интервале 1/25 с
JPEG_Q = 88                 # качество промежуточных кадров
BITRATE = 1_000_000         # стартовый битрейт VP8, бит/с; если файл больше SIZE_TARGET — перекодируем с меньшим
KEY_EVERY = 4.0             # ключевой кадр не реже чем раз в 4 с — для перемотки
SIZE_LIMIT = 15 * 1024 * 1024
SIZE_TARGET = int(14.2 * 1024 * 1024)
DUR_MIN, DUR_MAX = 60.0, 120.0
CPS = 16                    # скорость чтения подписи, знаков в секунду (допущение: спокойный темп субтитров)
CAP_MIN = 4.5               # подпись видна не меньше 4,5 с
LOCAL = ("file:", "data:", "blob:")
NB = "\u00a0"               # неразрывный пробел: перед тире, ₽ и в «1 из 7»
STEPS = 7                   # шагов в видео (значок «1 из 7» в подписи)

ONBOARDED = "if (!localStorage.getItem('fc.settings')) localStorage.setItem('fc.settings', JSON.stringify({ mode: 'demo', onboarded: true }));"
JS_CSP = """document.addEventListener('securitypolicyviolation', (e) => {
  (window.__cspViolations = window.__cspViolations || []).push(e.violatedDirective + ' ' + (e.blockedURI || ''));
});"""
JS_READY = "() => window.__fc && !window.__fc.ui.loading && document.getElementById('scroll').getAttribute('aria-busy') === 'false'"

# ---------------------------------------------------------------------------
# Слой записи: подпись внизу кадра, заставки, кружок касания. Только на время записи, поверх страницы.
# Цвета — из дизайн-системы (docs/03-design-system.md), шрифт — Manrope, встроенный в приложение.
# ---------------------------------------------------------------------------
JS_LAYER = r"""(capW) => {
  if (window.__rec) return true;
  const st = document.createElement('style');
  st.id = 'rec-style';
  st.textContent = `
#rec-layer{position:fixed;inset:0;z-index:2147483646;pointer-events:none;font-family:Manrope,system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#F4F7FF;-webkit-font-smoothing:antialiased}
#rec-layer *{pointer-events:none;box-sizing:border-box}
#rec-cap{position:absolute;left:24px;bottom:24px;width:${capW}px;padding:18px 26px 22px;border-radius:28px;
  background:linear-gradient(150deg,rgba(8,27,102,.95),rgba(3,11,46,.95));border:1px solid rgba(255,255,255,.32);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.45),0 18px 40px rgba(2,8,40,.55);opacity:0;transform:translateY(14px);
  transition:opacity .3s ease,transform .3s ease}
#rec-cap.on{opacity:1;transform:none}
#rec-cap .h{display:flex;align-items:center;gap:14px;font-size:27px;line-height:1.2;font-weight:800;letter-spacing:-.01em}
#rec-cap .n{flex:none;font-size:18px;line-height:1;font-weight:800;color:#061445;background:#7FE3FF;border-radius:999px;padding:7px 13px}
#rec-cap .t{margin:10px 0 0;font-size:23px;line-height:1.36;font-weight:600;color:#E3EAFF}
#rec-cap .nw{white-space:nowrap}
#rec-card{position:absolute;inset:0;display:grid;place-items:center;opacity:0;transition:opacity .5s ease;
  background:radial-gradient(900px 600px at 30% 25%,rgba(34,87,224,.9),rgba(11,35,128,.93) 55%,rgba(6,21,77,.96));
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
#rec-card.on{opacity:1}
#rec-card .in{max-width:1000px;padding:0 60px;text-align:left}
#rec-card .k{margin:0 0 18px;font-size:24px;font-weight:700;color:#7FE3FF;letter-spacing:.01em}
#rec-card h1{margin:0 0 22px;font-size:84px;line-height:1;font-weight:800;letter-spacing:-.03em}
#rec-card .l{margin:0 0 16px;font-size:32px;line-height:1.35;font-weight:600;color:#F4F7FF;max-width:30em}
#rec-card .l2{margin:0 0 16px;font-size:26px;line-height:1.4;font-weight:600;color:#C4D0F3;max-width:36em}
#rec-card .f{margin:34px 0 0;font-size:21px;line-height:1.4;font-weight:600;color:#C4D0F3}
#rec-card .play{display:flex;align-items:center;gap:18px;margin:34px 0 0;font-size:26px;font-weight:700;color:#F4F7FF}
#rec-card .play i{flex:none;width:76px;height:76px;border-radius:50%;background:linear-gradient(180deg,#FFFFFF,#CDEBFF);
  box-shadow:0 8px 24px rgba(76,195,255,.45);display:grid;place-items:center}
#rec-card.side{place-items:center start;background:linear-gradient(90deg,rgba(6,21,77,.99) 0,rgba(8,27,102,.98) 700px,rgba(8,27,102,0) 752px);
  backdrop-filter:none;-webkit-backdrop-filter:none}
#rec-card.side .in{max-width:700px;padding:0 0 0 76px}
#rec-card.side h1{font-size:78px}
#rec-card.side .l{font-size:28px;max-width:21em}
#rec-card .play i::after{content:"";margin-left:7px;border-style:solid;border-width:15px 0 15px 24px;border-color:transparent transparent transparent #061445}
#rec-mark{position:absolute;left:0;top:0;width:0;height:0;border-radius:18px;border:3px solid #7FE3FF;
  box-shadow:0 0 0 4px rgba(127,227,255,.22),0 0 28px rgba(127,227,255,.5);opacity:0;
  transition:opacity .25s ease,left .35s ease,top .35s ease,width .35s ease,height .35s ease}
#rec-mark.on{opacity:1}
#rec-cur{position:absolute;left:0;top:0;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;
  background:rgba(127,227,255,.38);border:2px solid #FFFFFF;box-shadow:0 0 0 2px rgba(6,20,69,.55),0 4px 12px rgba(2,8,40,.5);
  opacity:0;transition:opacity .3s ease}
#rec-cur.on{opacity:1}
.rec-rip{position:absolute;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;border:3px solid #7FE3FF;
  box-shadow:0 0 0 1px rgba(6,20,69,.4);animation:rec-rip .6s ease-out forwards}
@keyframes rec-rip{from{transform:scale(.6);opacity:1}to{transform:scale(2.8);opacity:0}}
#rec-back{position:absolute;left:0;top:0;display:flex;align-items:center;gap:12px;padding:12px 24px 12px 18px;border-radius:999px;
  background:linear-gradient(150deg,rgba(8,27,102,.96),rgba(3,11,46,.96));border:2px solid #7FE3FF;
  box-shadow:0 0 0 4px rgba(127,227,255,.22),0 10px 28px rgba(2,8,40,.55);font-size:22px;line-height:1;font-weight:800;color:#F4F7FF;
  opacity:0;transform:scale(.92);transition:opacity .2s ease,transform .2s ease}
#rec-back.on{opacity:1;transform:none}
#rec-back i{flex:none;width:0;height:0;border-style:solid;border-width:10px 16px 10px 0;border-color:transparent #7FE3FF transparent transparent}`;
  document.head.appendChild(st);
  const layer = document.createElement('div');
  layer.id = 'rec-layer';
  layer.setAttribute('aria-hidden', 'true');
  layer.innerHTML = '<div id="rec-mark"></div><div id="rec-card"><div class="in"></div></div><div id="rec-cap"><div class="h"><span class="n"></span><span class="tt"></span></div><p class="t"></p></div><div id="rec-cur"></div><div id="rec-back"><i></i><span>Назад</span></div>';
  document.body.appendChild(layer);
  const cap = layer.querySelector('#rec-cap'), card = layer.querySelector('#rec-card'), cur = layer.querySelector('#rec-cur'), mk = layer.querySelector('#rec-mark');
  let x = 0, y = 0, follow = false, swap = 0, liftT = 0, backT = 0;
  const bk = layer.querySelector('#rec-back');
  const place = (ms) => { cur.style.transition = `opacity .3s ease, transform ${ms}ms cubic-bezier(.45,0,.2,1)`; cur.style.transform = `translate(${x}px, ${y}px)`; };
  document.addEventListener('mousemove', (e) => { if (follow) { x = e.clientX; y = e.clientY; place(0); } }, true);
  // слова с дефисом («25-го», «e-mail») не переносятся по дефису: такие слова — в span с nowrap, текст — только через textContent
  const words = (el, text) => { el.textContent = ''; for (const part of text.split(/(\S*-\S*)/)) { if (!part) continue; if (part.includes('-')) { const s = document.createElement('span'); s.className = 'nw'; s.textContent = part; el.appendChild(s); } else el.appendChild(document.createTextNode(part)); } };
  const fill = (n, title, text) => { cap.querySelector('.n').textContent = n; words(cap.querySelector('.tt'), title); words(cap.querySelector('.t'), text); };
  window.__rec = {
    say(n, title, text) {
      clearTimeout(swap);
      if (!cap.classList.contains('on')) { fill(n, title, text); cap.classList.add('on'); return; }
      cap.classList.remove('on');
      swap = setTimeout(() => { fill(n, title, text); cap.classList.add('on'); }, 280);
    },
    hide() { clearTimeout(swap); cap.classList.remove('on'); },
    card(html, cls) { card.querySelector('.in').innerHTML = html; card.classList.toggle('side', cls === 'side'); card.classList.add('on'); },
    uncard() { card.classList.remove('on'); },
    cursor(on, cx, cy) { if (cx !== undefined) { x = cx; y = cy; place(0); } cur.classList.toggle('on', !!on); },
    glide(cx, cy, ms) { clearTimeout(liftT); cur.classList.add('on'); x = cx; y = cy; place(ms); },
    // после нажатия кружок гаснет, как отпущенный палец; при следующем движении появляется снова
    lift(ms) { clearTimeout(liftT); liftT = setTimeout(() => cur.classList.remove('on'), ms); },
    // рамка «смотрите сюда» вокруг элемента; новая рамка появляется на месте, следующая — переезжает
    mark(mx, my, mw, mh, mr) {
      const wasOn = mk.classList.contains('on');
      if (!wasOn) mk.style.transition = 'none';
      Object.assign(mk.style, { left: mx + 'px', top: my + 'px', width: mw + 'px', height: mh + 'px', borderRadius: mr + 'px' });
      if (!wasOn) { void mk.offsetWidth; mk.style.transition = ''; }
      mk.classList.add('on');
    },
    unmark() { mk.classList.remove('on'); },
    follow(on) { follow = !!on; },
    tap(cx, cy) { const r = document.createElement('div'); r.className = 'rec-rip'; r.style.left = cx + 'px'; r.style.top = cy + 'px'; layer.appendChild(r); setTimeout(() => r.remove(), 700); },
    pos() { return [x, y]; },
    // нажатие системной кнопки «Назад» телефона: значок рядом с телефоном, гаснет сам
    back(bx, by) { bk.style.left = bx + 'px'; bk.style.top = by + 'px'; bk.classList.add('on'); clearTimeout(backT); backT = setTimeout(() => bk.classList.remove('on'), 1300); },
  };
  return true;
}"""

# Плавная прокрутка внутри телефона или листа: ближайший прокручиваемый предок, видимая часть — над таб-баром.
JS_REVEAL = r"""([sel, where, gap]) => {
  const el = document.querySelector(sel);
  if (!el) return 'none';
  let sc = el.parentElement;
  while (sc && sc !== document.body) {
    const cs = getComputedStyle(sc);
    if (/(auto|scroll)/.test(cs.overflowY) && sc.scrollHeight > sc.clientHeight + 1) break;
    sc = sc.parentElement;
  }
  if (!sc || sc === document.body) return 'static';
  const r = el.getBoundingClientRect(), s = sc.getBoundingClientRect();
  let top = s.top + 6, bottom = s.bottom - 6;
  if (sc.id === 'scroll') { const seg = document.getElementById('seg'); if (seg) bottom = Math.min(bottom, seg.getBoundingClientRect().top - 10); }
  const foot = sc.querySelector('.op-foot, .sacts.pin');
  if (foot && sc.id === 'sheet') { const f = foot.getBoundingClientRect(); if (f.top > s.top + 100) bottom = Math.min(bottom, f.top - 6); }
  let delta = 0;
  if (where === 'start') delta = r.top - top - (gap || 0);
  else if (r.top < top || r.bottom > bottom) delta = (r.top + r.bottom) / 2 - (top + bottom) / 2;
  if (Math.abs(delta) < 2) return 'visible';
  if (window.__rec) window.__rec.unmark();
  window.__recScrolling = true;
  let last = performance.now();
  const onScroll = () => { last = performance.now(); };
  sc.addEventListener('scroll', onScroll, { passive: true });
  sc.scrollBy({ top: delta, behavior: 'smooth' });
  const t0 = performance.now();
  const tick = () => {
    const now = performance.now();
    if ((now - last > 180 && now - t0 > 250) || now - t0 > 2000) { sc.removeEventListener('scroll', onScroll); window.__recScrolling = false; return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return 'scrolled';
}"""


def fmt_time(sec):
    sec = max(0, int(round(sec)))
    return f"{sec // 60:02d}:{sec % 60:02d}"


def fmt_dur(sec):
    sec = int(round(sec))
    m, s = divmod(sec, 60)
    return f"{m}{NB}мин {s}{NB}с" if m else f"{s}{NB}с"


def fmt_mb(size):
    return f"{size / 1024 / 1024:.1f}".replace(".", ",") + f"{NB}МБ"


# ---------------------------------------------------------------------------
# Запись кадров: CDP screencast → JPEG во временной папке, по одному кадру на интервал 1/FPS
# ---------------------------------------------------------------------------
class Recorder:
    def __init__(self, ctx, pg, tmp):
        self.cdp = ctx.new_cdp_session(pg)
        self.tmp = tmp
        self.t0 = None
        self.pending = {}
        self.slots = []
        self.offsets = []
        self.errors = []
        self.stopped = False
        self.cdp.on("Page.screencastFrame", self._frame)

    def _frame(self, params):
        try:
            now = time.time()
            ts = params.get("metadata", {}).get("timestamp") or now
            self.offsets.append(now - ts)
            if self.t0 is None:
                self.t0 = ts
            slot = max(0, int((ts - self.t0) * FPS))
            prev = self.pending.get(slot)
            if prev is None or ts >= prev[0]:
                self.pending[slot] = (ts, params["data"])
            for s in [s for s in self.pending if s < slot - 2]:
                self._write(s, self.pending.pop(s)[1])
        except Exception as e:  # кадр пропущен — запись продолжается, причина видна в отчёте
            self.errors.append(f"{type(e).__name__}: {e}")
        finally:
            if not self.stopped:
                try:
                    self.cdp.send("Page.screencastFrameAck", {"sessionId": params["sessionId"]})
                except Exception:
                    pass

    def _write(self, slot, b64):
        (self.tmp / f"{slot:06d}.jpg").write_bytes(base64.b64decode(b64))
        self.slots.append(slot)

    def start(self):
        self.cdp.send("Page.startScreencast", {"format": "jpeg", "quality": JPEG_Q, "maxWidth": W, "maxHeight": H, "everyNthFrame": 1})

    def offset(self):
        s = sorted(self.offsets)
        return s[len(s) // 2] if s else 0.0

    def at(self, wall):
        """Время видео (с) для момента wall по часам скрипта."""
        return max(0.0, wall - self.offset() - (self.t0 or wall))

    def stop(self, pg):
        end_wall = time.time()
        self.cdp.send("Page.stopScreencast")
        pg.wait_for_timeout(300)
        self.stopped = True
        for s in sorted(self.pending):
            self._write(s, self.pending.pop(s)[1])
        self.slots = sorted(set(self.slots))
        return self.at(end_wall)


# ---------------------------------------------------------------------------
# Сценарий записи
# ---------------------------------------------------------------------------
class Demo:
    def __init__(self, pg, rec):
        self.pg, self.rec = pg, rec
        self.cap_until = 0.0
        self.chapters = []     # (время видео, номер, заголовок, текст)
        self.step_starts = []  # (время видео, подпись для README)

    # подписи и заставки
    def say(self, n, title, text, step_label=None):
        wait = self.cap_until - time.time()
        if wait > 0:
            self.pg.wait_for_timeout(int(wait * 1000))
        badge = f"{n}{NB}из{NB}{STEPS}"
        self.pg.evaluate("([n, a, b]) => window.__rec.say(n, a, b)", [badge, title, text])
        now = time.time()
        self.cap_until = now + max(CAP_MIN, 1.0 + len(text) / CPS)
        self.chapters.append((self.rec.at(now), n, title, text))
        if step_label:
            self.step_starts.append((self.rec.at(now), step_label))

    def settle(self):
        """Дождаться, пока текущую подпись успеют прочитать."""
        wait = self.cap_until - time.time()
        if wait > 0:
            self.pg.wait_for_timeout(int(wait * 1000))

    def card(self, html, hold, label, shown=False, keep=False):
        """Заставка; shown — уже на экране (видео начинается с неё), keep — видео заканчивается на ней."""
        if not shown:
            self.pg.evaluate("() => { window.__rec.hide(); window.__rec.unmark(); }")
            self.pg.evaluate("(h) => window.__rec.card(h)", html)
        now = time.time()
        self.chapters.append((self.rec.at(now), 0, label, ""))
        self.step_starts.append((self.rec.at(now), label))
        self.pg.wait_for_timeout(int(hold * 1000))
        if keep:
            return
        self.pg.evaluate("() => window.__rec.uncard()")
        self.pg.wait_for_timeout(550)

    # курсор и нажатия
    def wait(self, ms):
        self.pg.wait_for_timeout(ms)

    def reveal(self, sel, where="center", gap=0):
        r = self.pg.evaluate(JS_REVEAL, [sel, where, gap])
        if r == "scrolled":
            self.pg.wait_for_function("() => !window.__recScrolling", timeout=4000)
            self.wait(120)
        return r

    def glide(self, x, y):
        cx, cy = self.pg.evaluate("() => window.__rec.pos()")
        dist = math.hypot(x - cx, y - cy)
        ms = int(min(900, max(380, 300 + dist * 0.5)))
        self.pg.evaluate("([x, y, ms]) => window.__rec.glide(x, y, ms)", [x, y, ms])
        self.wait(ms + 80)

    def center(self, sel):
        loc = self.pg.locator(sel).first
        loc.wait_for(state="visible", timeout=10000)
        box = loc.bounding_box()
        return loc, box["x"] + box["width"] / 2, box["y"] + box["height"] / 2

    def point(self, sel, hold=0, where="center", dx=0.0):
        """Подвести кружок к элементу (без нажатия) — перед нажатием, пока читается подпись."""
        self.reveal(sel, where)
        loc = self.pg.locator(sel).first
        loc.wait_for(state="visible", timeout=10000)
        box = loc.bounding_box()
        self.glide(box["x"] + box["width"] * (0.5 + dx), box["y"] + box["height"] / 2)
        if hold:
            self.wait(hold)

    def look(self, sel, hold=0, where="center", gap=0, nth=0, pad=6):
        """Показать, куда смотреть: рамка вокруг элемента; кружок касания в это время скрыт и не закрывает текст."""
        self.reveal_nth(sel, nth, where, gap)
        self.pg.locator(sel).nth(nth).wait_for(state="visible", timeout=10000)
        b = self.pg.evaluate("""([sel, i]) => { const el = document.querySelectorAll(sel)[i]; const r = el.getBoundingClientRect();
          return { x: r.left, y: r.top, w: r.width, h: r.height, r: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 8 }; }""", [sel, nth])
        self.pg.evaluate("() => window.__rec.cursor(false)")
        self.pg.evaluate("([x, y, w, h, r]) => window.__rec.mark(x, y, w, h, r)",
                         [b["x"] - pad, b["y"] - pad, b["w"] + 2 * pad, b["h"] + 2 * pad, b["r"] + pad])
        self.wait(300)
        if hold:
            self.wait(hold)

    def reveal_nth(self, sel, nth, where="center", gap=0):
        if nth == 0:
            return self.reveal(sel, where, gap)
        uid = f"rec-look-{nth}"
        self.pg.evaluate("([sel, i, uid]) => { const el = document.querySelectorAll(sel)[i]; if (el) el.setAttribute('data-rec-look', uid); }", [sel, nth, uid])
        try:
            return self.reveal(f'[data-rec-look="{uid}"]', where, gap)
        finally:
            self.pg.evaluate("(uid) => { const el = document.querySelector(`[data-rec-look=\"${uid}\"]`); if (el) el.removeAttribute('data-rec-look'); }", uid)

    def tap(self, sel, after=650, where="center"):
        self.pg.evaluate("() => window.__rec.unmark()")
        self.reveal(sel, where)
        loc, x, y = self.center(sel)
        self.glide(x, y)
        self.pg.evaluate("([x, y]) => window.__rec.tap(x, y)", [x, y])
        self.wait(90)
        loc.click()
        self.pg.evaluate("() => window.__rec.lift(550)")
        self.wait(after)

    def tap_backdrop(self, after=650):
        """Нажатие на затемнённый фон над листом — лист закрывается."""
        if not self.pg.evaluate("() => document.getElementById('wrap').classList.contains('open')"):
            return
        self.pg.evaluate("() => window.__rec.unmark()")
        x, y = self.pg.evaluate("""() => { const s = document.getElementById('sheet').getBoundingClientRect(), w = document.getElementById('wrap').getBoundingClientRect();
          return [w.left + w.width / 2, Math.max(w.top + 120, s.top - 150)]; }""")
        self.glide(x, y)
        self.pg.evaluate("([x, y]) => window.__rec.tap(x, y)", [x, y])
        self.wait(90)
        self.pg.mouse.click(x, y)
        self.pg.evaluate("() => window.__rec.lift(550)")
        self.wait(after)

    def back(self, after=900):
        """Системная «Назад» телефона: значок «Назад» рядом с телефоном и шаг назад по истории (как кнопка Android)."""
        self.pg.evaluate("() => window.__rec.unmark()")
        bx, by = self.pg.evaluate("() => { const r = document.getElementById('device').getBoundingClientRect(); return [r.right + 28, r.bottom - 150]; }")
        self.pg.evaluate("([x, y]) => window.__rec.back(x, y)", [bx, by])
        self.wait(260)
        self.pg.go_back()
        self.wait(after)

    def close_sheets(self, n=3, after=500):
        """Закрыть открытые листы системной «Назад» — по одному."""
        for _ in range(n):
            if self.pg.locator("#wrap.open").count() == 0:
                break
            self.back(after)

    def drag_range(self, sel, value):
        """Перетащить ползунок input[type=range] к значению value — мышью, чтобы движение было видно."""
        self.pg.evaluate("() => window.__rec.unmark()")
        info = self.pg.evaluate("""(sel) => { const r = document.querySelector(sel); const b = r.getBoundingClientRect();
          return { x: b.left, y: b.top + b.height / 2, w: b.width, min: +r.min, max: +r.max, v: +r.value }; }""", sel)
        half = 14
        span = info["w"] - 2 * half
        fx = lambda v: info["x"] + half + span * (v - info["min"]) / (info["max"] - info["min"])
        x0, x1, y = fx(info["v"]), fx(value), info["y"]
        self.glide(x0, y)
        self.pg.mouse.move(x0, y)
        self.pg.evaluate("() => window.__rec.follow(true)")
        self.pg.mouse.down()
        steps = 24
        for i in range(1, steps + 1):
            self.pg.mouse.move(x0 + (x1 - x0) * i / steps, y)
            self.wait(28)
        self.pg.mouse.up()
        self.pg.evaluate("() => { window.__rec.follow(false); window.__rec.lift(550); }")


TITLE_CARD = (
    f'<p class="k">Видео-демо · MVP v3 · ноябрь 2026</p><h1>Финкалендарь</h1>'
    f'<p class="l">Когда придут деньги, когда платить и хватит ли до зарплаты{NB}— в одном календаре внутри приложения банка.</p>'
    f'<p class="f">Демо-данные, суммы условные, демо-дата 11 октября 2026</p>'
)
END_CARD = (
    f'<p class="k">MVP v3 · ноябрь 2026</p><h1>Финкалендарь</h1>'
    f'<p class="l">Один код{NB}— браузер, ПК и Android-приложение. Выписка разбирается на устройстве, без сети.</p>'
    f'<p class="l2">Всё, что приложение хранит на устройстве, удаляется в один шаг: «Мои данные» → «Удалить всё».</p>'
    f'<p class="l2">Попробовать самим: app/index.html из репозитория{NB}— двойным щелчком, без установки.</p>'
    f'<p class="f">Демо-данные, суммы условные, демо-дата 11 октября 2026</p>'
)


def poster_card(duration):
    return TITLE_CARD.replace('<p class="f">', f'<p class="play"><i></i>Семь шагов за {fmt_dur(duration)}</p><p class="f">')


JS_MARK_FREE = """() => { const b = document.querySelector('#sheet [data-act="buy-add"][data-v="move"]');
  const v = b && (b.closest('.vrow') || b.parentElement); if (!v) return false; v.setAttribute('data-rec-free', '1'); return true; }"""


def scenario(d):
    """Шаги видео. Селекторы — как в qa/tools/app_flows.py (flow_onboarding, flow_main, flow_wallet, flow_nav_limits,
    flow_cats, flow_desktop, flow_import)."""
    pg = d.pg
    d.card(TITLE_CARD, 3.6, "Заставка", shown=True)
    dev = pg.evaluate("() => { const r = document.getElementById('device').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.62]; }")
    pg.evaluate("([x, y]) => window.__rec.cursor(false, x, y)", dev)

    # 1. Первый запуск на телефоне: три экрана знакомства и подсказки на главном
    d.say(1, "Первый запуск: знакомство за три экрана",
          f"Что такое Финкалендарь, что в нём можно сделать и откуда данные{NB}— три коротких экрана.",
          "1. Первый запуск: знакомство")
    d.look("#onb .welcome", 1500)
    d.tap('#onb [data-act="onb-screen"]', 1200)
    d.tap('#onb [data-act="onb-screen"]', 900)
    pg.wait_for_function(JS_READY, timeout=15000)
    d.say(1, "Первый запуск: знакомство за три экрана",
          "Одна главная кнопка: посмотреть на примере клиента. Затем подсказки на главном экране.")
    d.tap('#onb [data-act="onb-demo"]', 2500)
    d.tap('#onb [data-act="onb-next"]', 2300)
    d.tap('#onb [data-act="onb-done"]', 600)

    # 2. Прогноз до выплаты: вывод одной строкой, календарь, перенос аванса
    d.say(2, "Хватит ли до выплаты",
          f"Сколько на карте и хватит ли до зарплаты{NB}— одной строкой. Сразу под ней{NB}— календарь месяца.",
          "2. Прогноз до выплаты")
    d.look('#b-hero [data-act="verdict"]', 1600)
    d.look("#b-cal .grid", 1200)
    d.tap('.day[data-date="2026-10-23"]', 900)
    d.say(2, "Хватит ли до выплаты",
          f"Аванс 25-го выпал на воскресенье{NB}— по производственному календарю выплата сдвинута на 23-е.")
    d.look("#dayStrip", 0)

    # 3. «Мои деньги»: наличные и счета других банков — в прогнозе, только на устройстве
    d.say(3, "«Мои деньги»: всё в одной сумме",
          "Наличные, карты и вклады других банков можно добавить сами. Записи хранятся только на устройстве.",
          "3. «Мои деньги»")
    d.tap('#b-fc [data-act="how"]', 900)
    d.tap('#sheet [data-act="settings"]', 1000)
    d.reveal("#walletForm", "center")
    d.tap("#wName", 200)
    pg.locator("#wName").press_sequentially("Наличные дома", delay=50)
    d.tap("#wAmt", 200)
    pg.locator("#wAmt").press_sequentially("5000", delay=85)
    d.tap('#walletForm button[type="submit"]', 900)
    d.reveal("#sheet .wallet-total", "start", 8)
    d.look("#sheet .wallet-total", 1200)

    # 4. «Траты»: лимит на «Развлечения» и метка «Нужно / Хочется»
    d.say(4, "«Траты»: лимит на «Развлечения»",
          "Траты разложены по категориям сами, по коду магазина. На любую категорию можно поставить лимит.",
          "4. «Траты»: лимит на «Развлечения», «Нужно / Хочется»")
    d.close_sheets()
    d.tap('#seg [data-v="spend"]', 1000)
    d.tap('#scroll [data-act="cat"][data-cat="entertainment"]', 900)
    d.tap('#sheet [data-act="limit-edit"]', 600)
    pg.locator("#limAmt").press_sequentially("3000", delay=85)
    d.tap('#sheet [data-act="limit-period"][data-p="month"]', 400)
    d.tap('#sheet [data-act="limit-save"]', 800)
    d.say(4, "«Траты»: лимит на «Развлечения»",
          "Видно, сколько осталось и когда лимит закончится при таком темпе трат.")
    d.look("#sheet .cat-limit", 1800)
    d.say(4, "«Траты»: «Нужно» или «Хочется»",
          f"Любую трату можно отметить «Нужно» или «Хочется»{NB}— на «Тратах» появятся суммы по меткам.")
    d.tap('#sheet .rows [data-act="op"]', 900)
    d.tap('#sheet [data-act="op-tag"][data-tag="want"]', 900)
    d.close_sheets(after=650)
    d.reveal("#scroll #b-tags", "center")
    d.look("#scroll #b-tags", 1700)   # суммы по меткам — дольше: действия под подписью дольше её чтения

    # 5. «Планирую покупку»: коляска — пример из панели «Что посмотреть за 3 минуты» (клиент с запасом)
    d.say(5, "«Планирую покупку»: коляска",
          f"Клиент с запасом хочет коляску за 50{NB}000{NB}₽ к 10 декабря. Ответ{NB}— одной строкой.",
          "5. «Планирую покупку»: коляска")
    d.tap('#pTour [data-v="buy"]', 1100)
    pg.wait_for_selector("#bAns", timeout=8000)
    d.look("#bAns", 1400)
    d.say(5, "«Планирую покупку»: коляска",
          f"Сначала{NB}— бесплатное: перенести покупку на 17 декабря. Предложения банка{NB}— только если клиент их включил.")
    if pg.evaluate(JS_MARK_FREE):
        d.look('#sheet [data-rec-free="1"]', 2200)
    else:
        d.look('#sheet [data-act="buy-add"][data-v="move"]', 2200)
    d.tap('#sheet [data-act="buy-add"][data-v="move"]', 1500)

    # 6. Импорт выписки другого банка: встроенный пример и «Что мы удалили»
    d.say(6, "Выписка другого банка: что мы удалили",
          f"На телефоне «Запросить выписку» открывает приложение банка, на ПК{NB}— «Загрузить выписку». Здесь{NB}— встроенный пример.",
          "6. Выписка другого банка: «Что мы удалили»")
    d.reveal("#b-hero", "start")
    d.tap('#b-hero [data-act="import-open"][data-entry="home"]', 1000)
    d.point('#sheet [data-act="imp-sample"]', 400)
    d.tap('#sheet [data-act="imp-sample"]', 200)
    pg.wait_for_function("() => window.__fc.importStep === 'report'", timeout=20000)
    d.wait(500)
    d.say(6, "Выписка другого банка: что мы удалили",
          "До сохранения убраны ФИО, паспорт, дата рождения, адрес, ИНН, СНИЛС, телефоны, e-mail, полные номера карт и счетов.")
    d.look("#sheet .shield", 0, where="start", gap=10)

    # 7. «Назад» телефона: отчёт закрывается, выписка не добавляется, календарь — там же
    d.say(7, f"«Назад»{NB}— на шаг назад, как везде",
          f"«Назад» телефона закрывает отчёт: выписка не добавлена, файл не сохранён. Календарь{NB}— там же, где был.",
          "7. «Назад»")
    d.wait(1000)
    d.back(1400)
    d.look("#b-cal .grid", 0)
    d.settle()
    pg.evaluate("() => window.__rec.cursor(false)")
    d.card(END_CARD, 4.6, "Итог", keep=True)


# ---------------------------------------------------------------------------
# Кодирование (WebCodecs в Chrome) и упаковка в WebM
# ---------------------------------------------------------------------------
ENC_HTML = r"""<!doctype html><meta charset="utf-8"><title>encoder</title><script>
let enc = null, chunks = [], err = null;
function init(cfg) {
  chunks = []; err = null;
  enc = new VideoEncoder({
    output: (c) => { const u = new Uint8Array(c.byteLength); c.copyTo(u); chunks.push({ ts: c.timestamp, key: c.type === 'key', u }); },
    error: (e) => { err = String(e); },
  });
  enc.configure(cfg);
  return true;
}
async function push(batch) {
  for (const f of batch) {
    const blob = await (await fetch('data:image/jpeg;base64,' + f.b64)).blob();
    const bmp = await createImageBitmap(blob);
    const vf = new VideoFrame(bmp, { timestamp: f.ts });
    while (enc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2));
    enc.encode(vf, { keyFrame: !!f.key });
    vf.close(); bmp.close();
  }
  return { n: chunks.length, err };
}
async function finish() { await enc.flush(); enc.close(); return { n: chunks.length, err }; }
function b64(u) { return new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result.slice(fr.result.indexOf(',') + 1)); fr.readAsDataURL(new Blob([u])); }); }
async function take(i, n) { const out = []; for (const c of chunks.slice(i, i + n)) out.push({ ts: c.ts, key: c.key, b64: await b64(c.u) }); return out; }
</script>"""


def encode(browser, tmp, slots, bitrate):
    ctx = browser.new_context()
    page = ctx.new_page()
    html = tmp / "encoder.html"
    html.write_text(ENC_HTML, encoding="utf-8")
    page.goto(html.as_uri())
    cfg = {"codec": "vp8", "width": W, "height": H, "bitrate": int(bitrate), "framerate": FPS, "bitrateMode": "variable",
           "latencyMode": "quality", "hardwareAcceleration": "prefer-software"}
    ok = page.evaluate("async (c) => (await VideoEncoder.isConfigSupported(c)).supported", cfg)
    if not ok:
        raise RuntimeError("VideoEncoder не поддерживает VP8 с такими параметрами")
    page.evaluate("(c) => init(c)", cfg)
    batch, last_key = [], -10 ** 9
    for i, s in enumerate(slots):
        key = i == 0 or (s - last_key) >= KEY_EVERY * FPS
        if key:
            last_key = s
        batch.append({"ts": s * 1_000_000 // FPS, "key": key, "b64": base64.b64encode((tmp / f"{s:06d}.jpg").read_bytes()).decode()})
        if len(batch) == 12:
            r = page.evaluate("(b) => push(b)", batch)
            if r["err"]:
                raise RuntimeError("ошибка кодера: " + r["err"])
            batch = []
    if batch:
        page.evaluate("(b) => push(b)", batch)
    res = page.evaluate("() => finish()")
    if res["err"]:
        raise RuntimeError("ошибка кодера: " + res["err"])
    chunks, i = [], 0
    while i < res["n"]:
        part = page.evaluate("([i, n]) => take(i, n)", [i, 150])
        chunks += [{"ts": c["ts"], "key": c["key"], "data": base64.b64decode(c["b64"])} for c in part]
        i += 150
    ctx.close()
    return chunks


def _vsize(n):
    for length in range(1, 9):
        if n < (1 << (7 * length)) - 1:
            return (n | (1 << (7 * length))).to_bytes(length, "big")
    raise ValueError(n)


def _el(eid, payload):
    return eid.to_bytes((eid.bit_length() + 7) // 8, "big") + _vsize(len(payload)) + payload


def _el8(eid, payload):
    """Элемент с размером в 8 байт (сегмент и кластеры)."""
    return eid.to_bytes((eid.bit_length() + 7) // 8, "big") + (len(payload) | (1 << 56)).to_bytes(8, "big") + payload


def _u(eid, v, width=None):
    return _el(eid, v.to_bytes(width or max(1, (v.bit_length() + 7) // 8), "big"))


def _s(eid, v):
    return _el(eid, v.encode("utf-8"))


def mux_webm(chunks, duration_ms):
    """WebM: заголовок EBML, сегмент с SeekHead, Info (длительность), Tracks (VP8, цвет BT.709 полного диапазона —
    так кодирует WebCodecs), кластеры с SimpleBlock (новый кластер — на каждом ключевом кадре) и Cues для перемотки."""
    ebml = _el(0x1A45DFA3, _u(0x4286, 1) + _u(0x42F7, 1) + _u(0x42F2, 4) + _u(0x42F3, 8) + _s(0x4282, "webm") + _u(0x4287, 4) + _u(0x4285, 2))
    info = _el(0x1549A966, _u(0x2AD7B1, 1_000_000) + _el(0x4489, struct.pack(">d", float(duration_ms)))
               + _s(0x7BA9, "Финкалендарь: видео-демо MVP v3") + _s(0x4D80, "record_demo.py") + _s(0x5741, "record_demo.py"))
    colour = _el(0x55B0, _u(0x55B1, 1) + _u(0x55B9, 2) + _u(0x55BA, 13) + _u(0x55BB, 1))
    video = _el(0xE0, _u(0xB0, W) + _u(0xBA, H) + colour)
    tracks = _el(0x1654AE6B, _el(0xAE, _u(0xD7, 1) + _u(0x73C5, 1) + _u(0x83, 1) + _u(0x9C, 0) + _s(0x86, "V_VP8") + video))

    def seekhead(pos):
        return _el(0x114D9B74, b"".join(_el(0x4DBB, _el(0x53AB, i.to_bytes(4, "big")) + _u(0x53AC, p, 8)) for i, p in pos))

    sh_len = len(seekhead([(0x1549A966, 0), (0x1654AE6B, 0), (0x1C53BB6B, 0)]))
    pos_info = sh_len
    pos_tracks = pos_info + len(info)
    off = pos_tracks + len(tracks)
    clusters, cues = [], []
    cur, cur_tc = None, 0
    for c in chunks:
        ms = c["ts"] // 1000
        if cur is None or c["key"] or ms - cur_tc > 30000:
            if cur is not None:
                blob = _el8(0x1F43B675, bytes(cur))
                clusters.append(blob)
                off += len(blob)
            cur, cur_tc = bytearray(_u(0xE7, ms)), ms
            if c["key"]:
                cues.append((ms, off))
        cur += _el(0xA3, b"\x81" + struct.pack(">h", ms - cur_tc) + (b"\x80" if c["key"] else b"\x00") + c["data"])
    if cur is not None:
        blob = _el8(0x1F43B675, bytes(cur))
        clusters.append(blob)
        off += len(blob)
    cues_el = _el(0x1C53BB6B, b"".join(_el(0xBB, _u(0xB3, t) + _el(0xB7, _u(0xF7, 1) + _u(0xF1, p))) for t, p in cues))
    body = bytearray(seekhead([(0x1549A966, pos_info), (0x1654AE6B, pos_tracks), (0x1C53BB6B, off)]))
    body += info + tracks
    for blob in clusters:
        body += blob
    assert len(body) == off
    body += cues_el
    return ebml + _el8(0x18538067, bytes(body))


# ---------------------------------------------------------------------------
# Проверка готового видео в Chrome: метаданные, перемотка, кадры
# ---------------------------------------------------------------------------
PLAYER = '<!doctype html><meta charset="utf-8"><title>player</title><style>html,body{margin:0;background:#000}video{display:block;width:%dpx;height:%dpx}</style><video id="v" muted preload="auto" src="%s"></video>'
JS_META = """async () => { const v = document.getElementById('v');
  if (v.readyState < 1) await new Promise((r) => { const t = setTimeout(r, 8000); v.addEventListener('loadedmetadata', () => { clearTimeout(t); r(); }, { once: true }); v.addEventListener('error', () => { clearTimeout(t); r(); }, { once: true }); });
  return { rs: v.readyState, err: v.error ? (v.error.message || String(v.error.code)) : null, duration: v.duration, w: v.videoWidth, h: v.videoHeight,
    seekable: v.seekable.length ? v.seekable.end(v.seekable.length - 1) : 0 }; }"""
JS_SEEK = """async (t) => { const v = document.getElementById('v');
  const ok = await new Promise((r) => { const tm = setTimeout(() => r(false), 8000); v.addEventListener('seeked', () => { clearTimeout(tm); r(true); }, { once: true }); v.currentTime = t; });
  return { ok, t: v.currentTime, err: v.error ? String(v.error.code) : null }; }"""


def verify_video(browser, path, shots, out_dir, problems, clean="demo-[0-9]*.png"):
    """Открыть видео в Chrome, проверить метаданные и перемотку, снять кадры в моменты shots [(время, имя)].
    Перед съёмкой из out_dir удаляются прежние кадры того же вида (clean): кадры записи и кадры --check не мешают друг другу."""
    ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    tmp_dir = pathlib.Path(tempfile.mkdtemp(prefix="fc-player-"))
    tmp_html = tmp_dir / "player.html"
    tmp_html.write_text(PLAYER % (W, H, path.resolve().as_uri()), encoding="utf-8")
    try:
        page.goto(tmp_html.as_uri())
        meta = page.evaluate(JS_META)
        if meta["err"] or meta["rs"] < 1:
            problems.append(f"Chrome не открыл видео: {meta}")
            return meta, []
        if out_dir:
            out_dir.mkdir(parents=True, exist_ok=True)
            for old in out_dir.glob(clean):
                old.unlink()
        saved = []
        for t, name in shots:
            r = page.evaluate(JS_SEEK, min(t, meta["duration"] - 0.05))
            if not r["ok"]:
                problems.append(f"перемотка к {t:.1f} с не завершилась")
                continue
            page.wait_for_timeout(250)
            if out_dir:
                target = out_dir / name
                page.locator("#v").screenshot(path=str(target))
                saved.append(target)
        if errors:
            problems.append("ошибки страницы проигрывателя: " + "; ".join(errors[:3]))
        return meta, saved
    finally:
        ctx.close()
        shutil.rmtree(tmp_dir, ignore_errors=True)


def check_only(args):
    path = pathlib.Path(args.out) / VIDEO
    problems = []
    if not path.exists():
        print(f"нет файла {path}")
        return 1
    size = path.stat().st_size
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True)
        meta, _ = verify_video(b, path, [], None, problems)
        dur = meta.get("duration") or 0
        shots = [(dur * k / 7 + 0.5, f"demo-check-{k + 1}.png") for k in range(7)]
        _, saved = verify_video(b, path, shots, pathlib.Path(args.frames), problems, clean="demo-check-*.png")
        b.close()
    report(size, dur, meta, problems, saved)
    return 1 if problems else 0


def report(size, dur, meta, problems, saved):
    ok_size = size <= SIZE_LIMIT
    ok_dur = DUR_MIN <= dur <= DUR_MAX
    print(f"{'PASS' if ok_size else 'FAIL'}  размер {size} байт ({fmt_mb(size).replace(NB, ' ')}), предел 15 МБ")
    print(f"{'PASS' if ok_dur else 'FAIL'}  длительность {dur:.1f} с, нужно 60–120 с")
    print(f"{'PASS' if meta.get('w') == W and meta.get('h') == H else 'FAIL'}  Chrome открыл видео: {meta.get('w')}×{meta.get('h')}, длительность по метаданным {meta.get('duration', 0):.2f} с, перемотка до {meta.get('seekable', 0):.2f} с")
    if not ok_size:
        problems.append("размер больше 15 МБ")
    if not ok_dur:
        problems.append("длительность вне 60–120 с")
    if meta.get("w") != W or meta.get("h") != H:
        problems.append("размер кадра не 1440×900")
    for s in saved:
        print(f"кадр: {s}")
    for pr in problems:
        print(f"FAIL  {pr}")
    print("Итог: " + ("все проверки пройдены" if not problems else f"замечаний {len(problems)}"))


def update_readme(readme, duration, size, steps):
    if not readme.exists():
        return
    text = readme.read_text(encoding="utf-8")
    rows = "\n".join(f"| {fmt_time(t)} | {label} |" for t, label in steps)
    block = (
        "<!-- запись: начало -->\n"
        f"Длительность{NB}— {fmt_dur(duration)}, размер{NB}— {fmt_mb(size)}; WebM (VP8), 1440{NB}×{NB}900, {FPS}{NB}кадров в секунду, без звука.\n\n"
        "| Время | Шаг |\n| --- | --- |\n" + rows + "\n"
        "<!-- запись: конец -->"
    )
    new = re.sub(r"<!-- запись: начало -->.*?<!-- запись: конец -->", lambda m: block, text, flags=re.S)
    readme.write_text(new.replace(NB, "&nbsp;"), encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="Видео-демо MVP v3 Финкалендаря")
    ap.add_argument("--check", action="store_true", help="только проверить готовое видео")
    ap.add_argument("--out", default=str(HERE), help="папка для видео и обложки (по умолчанию — папка скрипта)")
    ap.add_argument("--frames", default=str(FRAMES), help="папка для кадров проверки")
    args = ap.parse_args()
    if args.check:
        sys.exit(check_only(args))

    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    problems, requests = [], []
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="fc-demo-"))
    t_start = time.time()
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(channel="chrome", headless=True)
            ctx = b.new_context(viewport={"width": W, "height": H}, device_scale_factor=1, locale="ru-RU")
            pg = ctx.new_page()
            pg.add_init_script(JS_CSP)
            pg.on("console", lambda m: problems.append(f"консоль {m.type}: {m.text[:160]}") if m.type in ("error", "warning") else None)
            pg.on("pageerror", lambda e: problems.append(f"ошибка страницы: {e}"))
            seen = set()

            def on_request(r):
                if id(r) in seen:
                    return
                seen.add(id(r))
                requests.append(r.url)

            pg.on("request", on_request)
            ctx.on("request", on_request)
            pg.goto(APP_URL, wait_until="domcontentloaded")
            pg.wait_for_selector("#onb .welcome", timeout=15000)   # первый запуск: знакомство
            pg.wait_for_timeout(600)
            cap_w = pg.evaluate("() => Math.floor(document.getElementById('device').getBoundingClientRect().left - 48)")
            pg.evaluate(JS_LAYER, cap_w)
            pg.evaluate("(h) => window.__rec.card(h, 'side')", TITLE_CARD)
            pg.wait_for_timeout(800)

            rec = Recorder(ctx, pg, tmp)
            rec.start()
            pg.wait_for_timeout(200)
            demo = Demo(pg, rec)
            scenario(demo)
            duration = rec.stop(pg)
            csp = pg.evaluate("() => window.__cspViolations || []")
            problems.extend(f"нарушение CSP: {x}" for x in csp)
            problems.extend(f"кадр записи: {x}" for x in rec.errors[:3])
            ctx.close()
            print(f"запись: {duration:.1f} с, кадров {len(rec.slots)}", flush=True)

            # кодирование: если файл больше SIZE_TARGET — ещё раз с меньшим битрейтом
            bitrate, webm = BITRATE, b""
            for attempt in range(4):
                chunks = encode(b, tmp, rec.slots, bitrate)
                webm = mux_webm(chunks, duration * 1000)
                print(f"кодирование: VP8 {bitrate // 1000} кбит/с → {len(webm)} байт", flush=True)
                if len(webm) <= SIZE_TARGET:
                    break
                bitrate = int(bitrate * SIZE_TARGET / len(webm) * 0.93)
            video = out / VIDEO
            video.write_bytes(webm)

            # кадры для проверки: каждая подпись — за 0,8 с до смены (действие под ней уже показано), заставки — через 1,6 с
            shots = []
            for k, (t, n, title, text) in enumerate(demo.chapters):
                nxt = demo.chapters[k + 1][0] if k + 1 < len(demo.chapters) else duration
                at = max(t + 1.0, nxt - 0.8) if n else t + 1.6
                shots.append((at, f"demo-{k + 1:02d}-{'card' if not n else f'step{n}'}.png"))
            meta, saved = verify_video(b, video, shots, pathlib.Path(args.frames), problems)

            # обложка: заставка поверх первого экрана, с длительностью и значком воспроизведения
            pctx = b.new_context(viewport={"width": W, "height": H}, device_scale_factor=1, locale="ru-RU")
            pp = pctx.new_page()
            pp.add_init_script(ONBOARDED)
            pp.goto(APP_URL, wait_until="domcontentloaded")
            pp.wait_for_function(JS_READY, timeout=15000)
            pp.evaluate(JS_LAYER, cap_w)
            pp.evaluate("(h) => window.__rec.card(h, 'side')", poster_card(duration))
            pp.wait_for_timeout(900)
            pp.screenshot(path=str(out / POSTER))
            pctx.close()
            b.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    bad = [u for u in requests if not u.startswith(LOCAL)]
    schemes = {}
    for u in requests:
        sch = u.split(":", 1)[0] + ":"
        schemes[sch] = schemes.get(sch, 0) + 1
    print(f"{'PASS' if not bad else 'FAIL'}  запросы страницы приложения: " + ", ".join(f"{k} {v}" for k, v in sorted(schemes.items())) + (f"; сетевые: {bad[:3]}" if bad else "; сетевых нет"))
    if bad:
        problems.append("сетевые запросы: " + "; ".join(bad[:5]))
    console = [x for x in problems if x.startswith(("консоль", "ошибка страницы", "нарушение CSP"))]
    print(f"{'PASS' if not console else 'FAIL'}  консоль: ошибок и предупреждений нет, нарушений CSP нет" if not console else "FAIL  консоль и CSP: " + "; ".join(console[:5]))
    size = (out / VIDEO).stat().st_size
    report(size, duration, meta, problems, saved)
    print("тайм-коды шагов:")
    for t, label in demo.step_starts:
        print(f"  {fmt_time(t)}  {label}")
    print(f"обложка: {out / POSTER}")
    if out.resolve() == HERE:
        update_readme(HERE / "README.md", duration, size, demo.step_starts)
    print(f"время работы скрипта: {time.time() - t_start:.0f} с")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
