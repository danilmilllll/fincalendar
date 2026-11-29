# -*- coding: utf-8 -*-
"""Сборка сводного PDF аналитики Финкалендаря.

Один исходник — docs/analytics/export/fincalendar-analytics.md.
Результат:
  docs/analytics/export/fincalendar-analytics.html — самодостаточный HTML
      (шрифт Manrope и картинки встроены base64, ни одного внешнего запроса);
  docs/analytics/export/fincalendar-analytics.pdf — A4, Chrome через Playwright,
      метаданные и оглавление-закладки через PyMuPDF.

Запуск из корня репозитория:
  python -X utf8 tools/analytics/build_pdf.py            # HTML + PDF + проверки
  python -X utf8 tools/analytics/build_pdf.py --html-only
  python -X utf8 tools/analytics/build_pdf.py --check    # только проверки готового PDF

Проверки при сборке и в режиме --check:
  - числа финансовой модели: фрагменты исходника сверяются со значениями
    docs/analytics/finmodel-data.json (NPV, окупаемость, цена пилота, гейт 1,
    юнит-экономика, торнадо, рычаги, ценность сделанной работы, расписание),
    плюс список устаревших значений прошлых версий;
  - в PDF только интернет-ссылки, нет локальных путей и заглушек,
    метаданные, оглавление, число страниц.
Содержание — с номерами страниц: второй проход рендера подставляет номера,
найденные в первом, и повторяет, пока они не сойдутся.

Сторонние пакеты: playwright (Python, системный Chrome) и pymupdf — уже
используются в репозитории. Конвертер Markdown — свой, минимальный:
заголовки, абзацы, списки, таблицы, жирный, курсив, код, ссылки, картинки,
маркер разрыва страницы <!-- pagebreak -->.
"""
from __future__ import annotations

import argparse
import base64
import html
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EXPORT = ROOT / "docs" / "analytics" / "export"
SRC = EXPORT / "fincalendar-analytics.md"
OUT_HTML = EXPORT / "fincalendar-analytics.html"
OUT_PDF = EXPORT / "fincalendar-analytics.pdf"
FONTS = ROOT / "app" / "vendor" / "fonts"

TITLE = "Финкалендарь — аналитика проекта. MVP v3, ноябрь 2026"
AUTHOR = "Команда Kaizen"

FONT_FACES = [
    ("manrope-cyrillic-wght-normal.woff2",
     "U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116"),
    ("manrope-latin-ext-wght-normal.woff2",
     "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,"
     "U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,"
     "U+2113,U+2C60-2C7F,U+A720-A7FF"),
    ("manrope-latin-wght-normal.woff2",
     "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,"
     "U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD"),
]


class BuildError(Exception):
    pass


# ---------------------------------------------------------------- Markdown

ENTITY_RE = re.compile(r"&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);")


def esc(text: str) -> str:
    """Экранирует HTML, но сохраняет сущности вида &nbsp; и &#8381;."""
    out, pos = [], 0
    for m in ENTITY_RE.finditer(text):
        out.append(html.escape(text[pos:m.start()], quote=False))
        out.append(m.group(0))
        pos = m.end()
    out.append(html.escape(text[pos:], quote=False))
    return "".join(out)


def slug(text: str, used: set) -> str:
    base = re.sub(r"<[^>]+>|&[a-z]+;", " ", text).lower()
    base = re.sub(r"[^0-9a-zа-яё]+", "-", base).strip("-") or "razdel"
    s, i = base, 2
    while s in used:
        s, i = f"{base}-{i}", i + 1
    used.add(s)
    return s


class Converter:
    def __init__(self, base_dir: Path):
        self.base_dir = base_dir
        self.links: list[str] = []
        self.images: list[str] = []
        self.toc: list[tuple[int, str, str]] = []
        self.used_ids: set = set()

    # inline ---------------------------------------------------------
    def image(self, alt: str, src: str) -> str:
        if re.match(r"^[a-z]+:", src, re.I):
            raise BuildError(f"картинка должна быть локальным файлом для встраивания: {src}")
        path = (self.base_dir / src).resolve()
        if not path.is_file():
            raise BuildError(f"нет файла картинки: {src}")
        mime = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
                "svg": "image/svg+xml", "webp": "image/webp"}[path.suffix.lower().lstrip(".")]
        data = base64.b64encode(path.read_bytes()).decode("ascii")
        self.images.append(src)
        return f'<img alt="{html.escape(alt)}" src="data:{mime};base64,{data}">'

    def inline(self, text: str) -> str:
        tokens: list[str] = []

        def keep(s: str) -> str:
            tokens.append(s)
            return f"\x00{len(tokens) - 1}\x00"

        # код
        text = re.sub(r"`([^`]+)`", lambda m: keep(f"<code>{esc(m.group(1))}</code>"), text)
        # картинки
        text = re.sub(r"!\[([^\]]*)\]\(([^)\s]+)\)", lambda m: keep(self.image(m.group(1), m.group(2))), text)

        # ссылки
        def link(m):
            label, url = m.group(1), m.group(2)
            if url.startswith("#"):
                return keep(f'<a href="{html.escape(url)}">{self.inline(label)}</a>')
            if not re.match(r"^https?://", url):
                raise BuildError(f"ссылка не на интернет-адрес: {url}")
            self.links.append(url)
            return keep(f'<a href="{html.escape(url)}">{self.inline(label)}</a>')

        text = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", link, text)

        # голые адреса
        def bare(m):
            url = m.group(0)
            trail = ""
            while url and url[-1] in ".,;:)»":
                trail = url[-1] + trail
                url = url[:-1]
            self.links.append(url)
            return keep(f'<a href="{html.escape(url)}">{esc(url)}</a>') + trail

        text = re.sub(r"https?://[^\s<>«»\"]+", bare, text)
        text = esc(text)
        text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
        text = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<em>\1</em>", text)
        while "\x00" in text:
            text = re.sub(r"\x00(\d+)\x00", lambda m: tokens[int(m.group(1))], text)
        return text

    # blocks ---------------------------------------------------------
    def table(self, rows: list[str]) -> str:
        def cells(line: str) -> list[str]:
            line = line.strip()
            if line.startswith("|"):
                line = line[1:]
            if line.endswith("|"):
                line = line[:-1]
            return [c.strip() for c in line.split("|")]

        head = cells(rows[0])
        aligns = []
        for c in cells(rows[1]):
            aligns.append("right" if c.endswith(":") and not c.startswith(":") else "")
        body = [cells(r) for r in rows[2:]]
        cls = ' class="img-row"' if all(re.fullmatch(r"!\[[^\]]*\]\([^)]+\)", c) or not c for c in (body[0] if body else [])) and body else ""
        if cls:
            cls = f' class="img-row cols{len(head)}"'
        out = [f"<table{cls}><thead><tr>"]
        for i, h in enumerate(head):
            al = f' style="text-align:{aligns[i]}"' if i < len(aligns) and aligns[i] else ""
            out.append(f"<th{al}>{self.inline(h)}</th>")
        out.append("</tr></thead><tbody>")
        for r in body:
            out.append("<tr>")
            for i, c in enumerate(r):
                al = f' style="text-align:{aligns[i]}"' if i < len(aligns) and aligns[i] else ""
                out.append(f"<td{al}>{self.inline(c)}</td>")
            out.append("</tr>")
        out.append("</tbody></table>")
        return "".join(out)

    def convert(self, md: str) -> str:
        lines = md.replace("\r\n", "\n").split("\n")
        out: list[str] = []
        i = 0
        while i < len(lines):
            line = lines[i]
            s = line.strip()
            if not s:
                i += 1
                continue
            if s == "<!-- pagebreak -->":
                out.append('<div class="pb"></div>')
                i += 1
                continue
            if s.startswith("<!--"):
                while i < len(lines) and "-->" not in lines[i]:
                    i += 1
                i += 1
                continue
            m = re.match(r"^(#{1,4})\s+(.*)$", s)
            if m:
                level = len(m.group(1))
                inner = self.inline(m.group(2))
                hid = slug(inner, self.used_ids)
                if level in (2, 3):
                    self.toc.append((level, re.sub(r"<[^>]+>", "", inner), hid))
                out.append(f'<h{level} id="{hid}">{inner}</h{level}>')
                i += 1
                continue
            if s.startswith("|"):
                rows = []
                while i < len(lines) and lines[i].strip().startswith("|"):
                    rows.append(lines[i])
                    i += 1
                out.append(self.table(rows))
                continue
            if s.startswith(">"):
                buf = []
                while i < len(lines) and lines[i].strip().startswith(">"):
                    buf.append(lines[i].strip()[1:].strip())
                    i += 1
                out.append(f'<div class="note">{self.inline(" ".join(buf))}</div>')
                continue
            lm = re.match(r"^([-*]|\d+\.)\s+", s)
            if lm:
                ordered = lm.group(1)[0].isdigit()
                items: list[str] = []
                while i < len(lines):
                    t = lines[i].strip()
                    mm = re.match(r"^([-*]|\d+\.)\s+(.*)$", t)
                    if mm and (mm.group(1)[0].isdigit()) == ordered:
                        items.append(mm.group(2))
                    elif t and items and lines[i].startswith("  "):
                        items[-1] += " " + t
                    else:
                        break
                    i += 1
                tag = "ol" if ordered else "ul"
                start = ""
                if ordered:
                    first = int(re.match(r"^(\d+)\.", s).group(1))
                    start = f' start="{first}"' if first != 1 else ""
                out.append(f"<{tag}{start}>" + "".join(f"<li>{self.inline(x)}</li>" for x in items) + f"</{tag}>")
                continue
            if re.fullmatch(r"!\[[^\]]*\]\([^)]+\)", s):
                mm = re.match(r"!\[([^\]]*)\]\(([^)]+)\)", s)
                out.append(f'<figure>{self.image(mm.group(1), mm.group(2))}</figure>')
                i += 1
                continue
            buf = [s]
            i += 1
            while i < len(lines):
                t = lines[i].strip()
                if not t or re.match(r"^(#{1,4}\s|\||>|[-*]\s|\d+\.\s|<!--)", t):
                    break
                buf.append(t)
                i += 1
            out.append(f"<p>{self.inline(' '.join(buf))}</p>")
        return "\n".join(out)


# ---------------------------------------------------------------- HTML

CSS = """
@page { size: A4; margin: 16mm 15mm 16mm 15mm; }
:root { --navy:#0B1A4A; --muted:#4A5A85; --accent:#1557E6; --deep:#06154D; --sky:#1FA8F0; --line:#D5DFF2; --pale:#EEF3FB; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin:0; font-family:'Manrope', system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif;
       font-size:10pt; line-height:1.48; color:var(--navy); font-variant-numeric: tabular-nums; }
.cover { height: 263mm; display:flex; flex-direction:column; justify-content:space-between;
         background: linear-gradient(160deg, #0B2380 0%, #06154D 70%, #030B2E 100%); color:#fff;
         border-radius: 6mm; padding: 22mm 18mm; margin: 0; page-break-after: always; }
.cover .kicker { font-size: 11pt; letter-spacing: .08em; text-transform: uppercase; color:#9FD8FF; font-weight:700; }
.cover h1 { font-size: 40pt; line-height:1.05; margin: 6mm 0 4mm; color:#fff; border:0; }
.cover .lead { font-size: 14pt; line-height:1.4; color:#DCEBFF; max-width: 150mm; }
.cover .meta { font-size: 10.5pt; color:#BFD6FF; line-height:1.6; }
.cover .bar { height: 3mm; width: 60mm; border-radius: 2mm; background: linear-gradient(90deg,#4CC3FF,#1FA8F0); margin-top: 8mm; }
h1 { font-size: 22pt; margin: 0 0 4mm; }
h2 { font-size: 17pt; margin: 0 0 3mm; padding: 0 0 2mm; border-bottom: 1.2mm solid var(--sky);
     page-break-before: always; break-before: page; color: var(--deep); }
h2.first { page-break-before: auto; break-before: auto; }
h3 { font-size: 12.5pt; margin: 5mm 0 2mm; color: var(--accent); page-break-after: avoid; break-after: avoid; }
h4 { font-size: 10.5pt; margin: 4mm 0 1.5mm; page-break-after: avoid; }
p { margin: 0 0 2.4mm; }
ul, ol { margin: 0 0 2.6mm; padding-left: 6mm; }
li { margin: 0 0 1.1mm; }
a { color: var(--accent); text-decoration: none; word-break: break-all; }
code { font-family: Consolas, 'Courier New', monospace; font-size: 9pt; background: var(--pale); padding: 0 1mm; border-radius: 1mm; }
table { width:100%; border-collapse: collapse; margin: 1.5mm 0 3.5mm; font-size: 8.8pt; page-break-inside: auto; }
thead { display: table-header-group; }
tr { page-break-inside: avoid; break-inside: avoid; }
th { background: #0B2380; color:#fff; font-weight: 700; text-align:left; padding: 1.6mm 2mm; vertical-align: bottom; }
td { border-bottom: 0.3mm solid var(--line); padding: 1.5mm 2mm; vertical-align: top; }
tbody tr:nth-child(even) td { background: #F6F9FE; }
table.img-row td, table.img-row th { text-align:center; background:#fff; border:0; vertical-align: top; }
table.img-row th { background:#fff; color: var(--muted); font-weight:700; }
table.img-row.cols3 img { max-height: 98mm !important; }
table.img-row.cols2 img { max-height: 100mm !important; }
table.img-row img { max-height: 112mm; max-width: 100%; border-radius: 3mm; border: 0.3mm solid var(--line); }
figure { margin: 2mm 0 3mm; text-align:center; }
figure img { max-width: 100%; max-height: 120mm; border-radius: 3mm; border: 0.3mm solid var(--line); }
.note { background: var(--pale); border-left: 1.2mm solid var(--accent); padding: 2.4mm 3.5mm; margin: 2mm 0 3.5mm;
        border-radius: 0 2mm 2mm 0; font-size: 9.4pt; color: var(--deep); page-break-inside: avoid; }
.toc { page-break-after: always; }
.toc h2 { page-break-before: auto; break-before: auto; }
.toc ol { list-style: none; padding: 0; margin: 0; }
.toc li { display:flex; gap: 3mm; padding: 0.25mm 0; font-size: 9.2pt; line-height: 1.38; border-bottom: 0.3mm dotted var(--line); }
.toc li.l2 { font-weight: 700; margin-top: 0.6mm; }
.toc li.l3 { padding-left: 7mm; font-size: 8.5pt; color: var(--muted); }
.toc a { color: inherit; word-break: normal; flex: 1; }
.toc .pg { margin-left: auto; min-width: 8mm; text-align: right; font-variant-numeric: tabular-nums; }
.pb { page-break-after: always; break-after: page; }
"""


def font_css() -> str:
    parts = []
    for name, rng in FONT_FACES:
        path = FONTS / name
        if not path.is_file():
            raise BuildError(f"нет шрифта: {path.relative_to(ROOT)}")
        data = base64.b64encode(path.read_bytes()).decode("ascii")
        parts.append("@font-face{font-family:'Manrope';font-style:normal;font-weight:200 800;"
                     f"font-display:block;src:url(data:font/woff2;base64,{data}) format('woff2');unicode-range:{rng};}}")
    return "\n".join(parts)


def build_html(pages: list[int] | None = None) -> tuple[str, Converter]:
    md = SRC.read_text(encoding="utf-8")
    # Обложка: всё до первого «## » — титульная страница.
    m = re.search(r"^## ", md, re.M)
    cover_md, body_md = (md[:m.start()], md[m.start():]) if m else ("", md)
    conv = Converter(SRC.parent)

    cover_all = [l.strip() for l in cover_md.strip().split("\n") if l.strip()]
    cover_lines = [l for l in cover_all if not l.startswith(">")]
    # Врезка «>» до первого раздела — на странице содержания.
    note_md = " ".join(l[1:].strip() for l in cover_all if l.startswith(">"))
    title = cover_lines[0].lstrip("# ").strip() if cover_lines else "Финкалендарь"
    rest = cover_lines[1:]
    kicker = conv.inline(rest[0]) if rest else ""
    lead = conv.inline(rest[1]) if len(rest) > 1 else ""
    meta = "<br>".join(conv.inline(x) for x in rest[2:])
    cover = (f'<section class="cover"><div><div class="kicker">{kicker}</div><h1>{esc(title)}</h1>'
             f'<div class="lead">{lead}</div><div class="bar"></div></div><div class="meta">{meta}</div></section>')

    body = conv.convert(body_md)
    body = body.replace("<h2 ", '<h2 class="first" ', 1)
    pg = (lambda i: f'<span class="pg">{pages[i]}</span>') if pages else (lambda i: '<span class="pg">00</span>')
    toc_items = "".join(
        f'<li class="l{lvl}"><a href="#{hid}">{esc(t) if "&" not in t else t}</a>{pg(i)}</li>'
        for i, (lvl, t, hid) in enumerate(conv.toc))
    note = f'<div class="note" style="margin-top:6mm">{conv.inline(note_md)}</div>' if note_md else ""
    toc = f'<section class="toc"><h2 id="soderzhanie">Содержание</h2><ol>{toc_items}</ol>{note}</section>'

    doc = ("<!DOCTYPE html><html lang=\"ru\"><head><meta charset=\"utf-8\">"
           "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'\">"
           f"<meta name=\"author\" content=\"{AUTHOR}\"><title>{esc(TITLE)}</title>"
           f"<style>{font_css()}\n{CSS}</style></head><body>{cover}{toc}{body}</body></html>")
    return doc, conv


# ---------------------------------------------------------------- PDF

FOOTER = ('<div style="width:100%;font-family:Arial,sans-serif;font-size:7.5pt;color:#4A5A85;'
          'padding:0 15mm;display:flex;justify-content:space-between;">'
          '<span>Финкалендарь · аналитика · MVP v3, ноябрь 2026 · Команда Kaizen</span>'
          '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>')


def render_pdf(html_path: Path, pdf_path: Path) -> None:
    from playwright.sync_api import sync_playwright

    requests: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        page = browser.new_page()
        page.on("request", lambda r: requests.append(r.url))
        page.goto(html_path.as_uri(), wait_until="load")
        page.evaluate("document.fonts.ready")
        fonts_ok = page.evaluate("document.fonts.check('12px Manrope', 'Финкалендарь')")
        if not fonts_ok:
            raise BuildError("шрифт Manrope не загрузился")
        page.pdf(path=str(pdf_path), format="A4", print_background=True,
                 display_header_footer=True, header_template="<div></div>", footer_template=FOOTER,
                 margin={"top": "16mm", "bottom": "16mm", "left": "15mm", "right": "15mm"})
        browser.close()
    external = [u for u in requests if not (u.startswith("file:") or u.startswith("data:"))]
    if external:
        raise BuildError(f"HTML сделал сетевые запросы: {external[:3]}")


def locate_headings(pdf_path: Path, toc: list[tuple[int, str, str]]) -> list[int]:
    """Номера страниц (с 1) для заголовков оглавления."""
    import pymupdf

    doc = pymupdf.open(str(pdf_path))
    pages, start = [], 2  # обложка и содержание
    for lvl, text, _ in toc:
        plain = html.unescape(re.sub(r"<[^>]+>", "", text)).replace(" ", " ")
        found = next((pno for pno in range(start, doc.page_count) if doc[pno].search_for(plain[:40])), None)
        if found is None:
            raise BuildError(f"заголовок не найден в PDF: {plain}")
        start = found
        pages.append(found + 1)
    doc.close()
    return pages


def finish_pdf(pdf_path: Path, toc: list[tuple[int, str, str]]) -> None:
    import pymupdf

    doc = pymupdf.open(str(pdf_path))
    marks = []
    start = 2  # обложка и содержание
    for lvl, text, _ in toc:
        plain = html.unescape(re.sub(r"<[^>]+>", "", text)).replace("\xa0", " ")
        probe = plain[:40]
        found = None
        for pno in range(start, doc.page_count):
            if doc[pno].search_for(probe):
                found = pno
                break
        if found is None:
            raise BuildError(f"заголовок не найден в PDF: {plain}")
        start = found
        marks.append([lvl - 1, plain, found + 1])
    doc.set_toc(marks)
    doc.set_metadata({"title": TITLE, "author": AUTHOR, "subject": "Описание проекта, рынок, финансовая модель, "
                      "защита данных, архитектура, план внедрения и пилот", "keywords": "Финкалендарь, MVP v3",
                      "creator": AUTHOR, "producer": AUTHOR})
    tmp = pdf_path.with_suffix(".tmp.pdf")
    doc.save(str(tmp), garbage=3, deflate=True)
    doc.close()
    tmp.replace(pdf_path)


# ---------------------------------------------------------------- числа финмодели

FINMODEL = ROOT / "docs" / "analytics" / "finmodel-data.json"
NB = "&nbsp;"
MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август",
          "сентябрь", "октябрь", "ноябрь", "декабрь"]


def _num(x: float, nd: int = 1, sign: bool = False) -> str:
    s = f"{abs(x):.{nd}f}".replace(".", ",")
    if sign:
        return ("−" if x < 0 else "+") + s
    return ("−" + s) if x < 0 else s


def _pct(x: float, nd: int = 1) -> str:
    return _num(x * 100, nd)


def _mln(x: float, sign: bool = True) -> str:
    return f"{_num(x, 1, sign)}{NB}млн{NB}₽"


def _month(n: int) -> str:
    """Месяц модели → «июль 2027» (месяц 1 — январь 2027)."""
    return f"{MONTHS[(n - 1) % 12]} {2027 + (n - 1) // 12}"


def _thousands(x: float) -> str:
    s = f"{round(x):,}".replace(",", NB)
    return s


def number_checks(d: dict) -> list[tuple[str, str]]:
    """Пары (что проверяем, фрагмент, который обязан быть в исходнике PDF)."""
    s, g, sl, wv = d["summary"], d["gate"], d["slide"], d["work_value"]
    tl = d["metrics_handoff"]["timeline_base"]
    sc = d["scenarios"]
    ue = sl["unit_economics_2029"]
    out: list[tuple[str, str]] = []
    add = lambda what, frag: out.append((what, frag))

    # календарь модели совпадает с подписями в данных
    for key, label in tl["calendar"].items():
        n = tl.get(key)
        if isinstance(n, int) and n <= 60 and label != _month(n):
            raise BuildError(f"месяц {key}: в данных «{label}», по счёту {_month(n)}")

    add("NPV за 3 и 5 лет", f"за 3{NB}года (2027–2029) {_mln(s['npv_3y_mln_rub'])}; за 5{NB}лет {_mln(s['npv_5y_mln_rub'])}")
    tail = lambda label: label.split("— ", 1)[-1]
    add("простая окупаемость", tail(s["payback_label"]))
    add("дисконтированная окупаемость", tail(s["discounted_payback_label"]))
    add("ROI за 3 года", f"— {_pct(s['roi_3y'])}{NB}%")
    add("пиковое финансирование", _mln(sc["base"]["peak_funding_mln_rub"], False))
    c = sc["base"]["costs_total_by_year_mln_rub"]
    add("затраты 2027 и 2028", f"{_num(c[0])} и {_num(c[1])}{NB}млн{NB}₽")
    add("юнит-экономика: доход", f"{_num(ue['revenue_rub'])}{NB}₽")
    add("юнит-экономика: маржинальный доход", f"{_num(ue['contribution_rub'])}{NB}₽")
    add("юнит-экономика: прибыль", f"прибыль {_num(ue['profit_rub'])}{NB}₽")
    add("безубыточность: активные", f"{_thousands(ue['break_even_active_users'])} активных пользователей — подключение {_pct(ue['break_even_connection_share'])}{NB}%")
    add("ценность для клиента", f"{round(s['client_net_benefit_rub_per_active_user_year'])}{NB}₽ в год")
    add("цена пилота", f"{_mln(g['pilot_price_mln_rub'], False)} до налога")
    pp, po = g["pilot_price_pess_opt_mln_rub"]
    add("цена пилота, пессимистичный и оптимистичный", f"в пессимистичном сценарии — {_mln(pp, False)}, в оптимистичном — {_mln(po, False)}")
    add("порог гейта 1", f"не ниже {_pct(s['gate1_threshold_active_users_share_of_test_group'], 2)}{NB}%")
    add("порог гейта 1 через активность", f"{_pct(s['gate1_threshold_active_users_share_via_r1'], 2)}{NB}%, когда активность ниже базы")
    add("база гейта 1", f"в базе — {_pct(g['base_values']['active_users_share_of_test_group'], 2)}{NB}%")
    add("порог u", f"| {_pct(s['gate1_threshold_u'])}{NB}% | 1,7 п.{NB}п. |")
    add("безубыточность по подключению", f"| {_pct(s['break_even_connection_share_2029_annual'])}{NB}% |")
    add("NPV 5 лет = 0", f"| {_pct(s['break_even_connection_share_5y'])}{NB}% |")
    add("NPV 3 года = 0", f"| {_pct(s['break_even_connection_share_3y'])}{NB}% |")
    add("NPV вперёд от гейта", f"в базовом сценарии — {_mln(s['forward_npv_decision_mln_rub'])}")
    add("опцион", f"не ниже {_pct(s['option_break_even_probability_full_world'])}{NB}%, если бы гейт")
    add("опцион, видимый гейту", f"не ниже {_pct(s['option_break_even_probability_gate_visible'])}{NB}% — для того")
    add("худший случай", f"{_mln(s['weak_effects_max_loss_pre_tax_mln_rub'], False)} к месяцу {s['weak_effects_max_loss_month']}, NPV за 5{NB}лет {_mln(s['weak_effects_npv_5y_mln_rub'])}")
    add("пересмотры", f"месяц {s['review1_month']} — проверка инвариантов и активности, месяц {s['review2_month']} — экономическое решение по NPV вперёд с месяца {s['review2_month'] + 1} до месяца 60")
    for key in ("pess", "opt"):
        x = sc[key]
        add(f"NPV, {key}", f"| {_mln(x['npv_3y_mln_rub'])} | {_mln(x['npv_5y_mln_rub'])} |")
    add("окупаемость оптимистичного", tail(sc["opt"]["payback_label"]))
    add("доля кредита в доходе", f"{_pct(s['credit_share_of_revenue_npv_3y'])}{NB}% дохода за 3{NB}года")
    add("рост конверсии кредита", f"в {_num(s['credit_conversion_multiplier_to_pay_back_alone'])} раза")
    add("эффекты раскатки", f"{_pct(s['rollout_drivers_share_of_revenue_npv_3y'])}{NB}% дохода модели")
    add("мощность удержания", f"около {_pct(s['power_retention_rollout'], 0)}{NB}% при группе 10{NB}% и {_pct(s['power_retention_holdout20'], 0)}{NB}% при 20{NB}%")
    lead = sl["leader"]
    add("банк-лидер", f"NPV за 3{NB}года — {_mln(lead['npv_3y_mln_rub'])}, за 5{NB}лет — {_mln(lead['npv_5y_mln_rub'])}, простая окупаемость — месяц {lead['payback_month']}")
    add("запас банка-лидера", f"при росте всех затрат на {_pct(lead['cost_margin_3y'], 0)}{NB}%")
    for row in sl["tornado_top7"]:
        add(f"торнадо: {row['name']}", f"| {_mln(row['npv_pess'])} | {_mln(row['npv_opt'])} |")
    for row in sl["levers"]:
        add(f"рычаг: {row['name'][:40]}", f"| {_mln(row['delta_npv_3y_mln_rub'])} | {_mln(row['delta_npv_5y_mln_rub'])} |")
    shares = {r["driver"]: r["revenue_share_3y"] for r in sl["pilot_vs_rollout"]}
    for drv, label in [("Удержание зарплатных клиентов", "Удержание зарплатных клиентов"),
                       ("Потери по кредитным картам действующих держателей", "Снижение потерь по кредитным картам действующих держателей"),
                       ("Траты по карте банка", "Траты по карте банка"),
                       ("Партнёрские офферы", "Партнёрские предложения"),
                       ("Обращения в контакт-центр", "Меньше обращений в контакт-центр"),
                       ("Накопительные цели", "Накопительные цели"),
                       ("Кредит в момент нехватки: конверсии и ранний риск", "Кредит в момент нехватки")]:
        add(f"доля дохода: {label}", f"| {label} | {_pct(shares[drv])}{NB}% |")
    add("доля дохода: раннее взыскание", f"Ещё {_pct(shares['Экономия на раннем взыскании'])}{NB}% — экономия на раннем взыскании")
    add("доля дохода: сценарий выплаты", f"уменьшает доход на {_pct(-shares['Сценарий выплаты: остатки'])}{NB}%")
    b, fs, nsh = wv["base"]["mvp_v3"], wv["base"]["from_scratch"], wv["if_phase_not_shortened"]["mvp_v3"]
    add("ценность работы: команда", f"| {_num(b['team_fte_months_mvp'])} FTE-месяца | {_num(nsh['team_fte_months_mvp'])} FTE-месяца | {_num(fs['team_fte_months_mvp'])} FTE-месяца |")
    add("ценность работы: ИТ банка", f"| {_num(b['bank_it_fte_months_mvp'])} FTE-месяца | {_num(nsh['bank_it_fte_months_mvp'])} FTE-месяца | {_num(fs['bank_it_fte_months_mvp'])} FTE-месяца |")
    add("ценность работы: старт пилота", f"| месяц {b['start_month']} ({_month(b['start_month'])}) | месяц {nsh['start_month']} ({_month(nsh['start_month'])}) | месяц {fs['start_month']} ({_month(fs['start_month'])}) |")
    add("ценность работы: цена пилота", f"| {_mln(b['pilot_price_mln_rub'], False)} | {_mln(nsh['pilot_price_mln_rub'], False)} | {_mln(fs['pilot_price_mln_rub'], False)} |")
    add("ценность работы: NPV 3", f"| {_mln(b['npv_3y_mln_rub'])} | {_mln(nsh['npv_3y_mln_rub'])} | {_mln(fs['npv_3y_mln_rub'])} |")
    add("ценность работы: NPV 5", f"| {_mln(b['npv_5y_mln_rub'])} | {_mln(nsh['npv_5y_mln_rub'])} | {_mln(fs['npv_5y_mln_rub'])} |")
    add("ценность работы: окупаемость", f"| месяц {b['payback_month']} | месяц {nsh['payback_month']} | месяц {fs['payback_month']} |")
    vr = wv["value_range_base"]
    rng = lambda pair: f"{_num(pair[0])}–{_num(pair[1])}{NB}млн{NB}₽"
    add("диапазон ценности", f"цена пилота ниже на {rng(vr['pilot_price_lower_mln_rub'])}, NPV за 3{NB}года выше на {rng(vr['npv_3y_higher_mln_rub'])}")
    add("окупаемость раньше", f"раньше на {vr['payback_earlier_months'][0]}–{vr['payback_earlier_months'][1]} месяца")
    add("месяц раскатки в окне", f"{_mln(vr['window_month_npv_3y_mln_rub'], False)} даёт лишний месяц раскатки")
    rc = wv["rights_cost_break_even_mln_rub"]
    add("цена прав", f"не выше {_mln(rc['phase_as_modelled'], False)} до налога ({_mln(rc['phase_not_shortened'], False)}, если фаза не сократится)")
    pt = wv["packages_total"]
    add("пакеты: команда", f"{_num(pt['team_fte_months_mvp_v3'])} FTE-месяца вместо {round(pt['team_fte_months_from_scratch'])}")
    add("пакеты: ИТ банка", f"{round(pt['bank_it_fte_months_mvp_v3'])} FTE-месяцев в обоих случаях")
    m0, m1 = tl["mvp_phase_months"]
    p0, p1 = tl["pilot_months"]
    add("фаза MVP", f"месяцы {m0}–{m1} ({MONTHS[m0 - 1]}–{_month(m1)})")
    add("пилот", f"месяцы {p0}–{p1} ({MONTHS[p0 - 1]}–{_month(p1)})")
    add("гейт 1", f"месяц {tl['gate_month']} ({_month(tl['gate_month'])})")
    add("раскатка", f"с месяца {tl['scale_start_month']} ({_month(tl['scale_start_month'])})")
    add("партнёрские предложения", f"с месяца {tl['partner_offers_month']} ({_month(tl['partner_offers_month'])})")
    add("пересмотр 1", f"месяц {tl['review1_month']} ({_month(tl['review1_month'])})")
    add("пересмотр 2", f"месяц {tl['review2_month']} ({_month(tl['review2_month'])})")
    add("гейт 2: лимит до зарплаты", f"с месяца {tl['bridge_for_all_month']} ({_month(tl['bridge_for_all_month'])})")
    add("гейт 2: кредит на крупный платёж", f"с месяца {tl['installment_for_all_month']} ({_month(tl['installment_for_all_month'])})")
    pe = wv["by_scenario"]["pess"]["mvp_v3"]
    add("пессимистичное расписание", f"пилот — с месяца {pe['start_month']} ({_month(pe['start_month'])}), гейт 1 — месяц {pe['gate_month']} ({_month(pe['gate_month'])}), раскатка — с месяца {pe['scale_start_month']} ({_month(pe['scale_start_month'])})")
    nd = d["new_data_potential"]
    add("потенциал новых данных", f"+{_num(nd['profit_before_tax_uplift_mln_rub']['total_3y'], 2)}{NB}млн{NB}₽, NPV {_num(nd['npv_3y_uplift_mln_rub'], 2)}{NB}млн{NB}₽")
    conn = next(r for r in d["sensitivity"]["tornado"] if r.get("parameter") == "conn_share")
    add("цена ошибки подключения", f"при подключении {_pct(conn['values']['pess'], 0)}{NB}% NPV за 5{NB}лет {_mln(conn['npv_5y_mln_rub']['pess'])}, при {_pct(conn['values']['opt'], 0)}{NB}% — {_mln(conn['npv_5y_mln_rub']['opt'])}")
    return out


# Числа прошлых версий: их не должно остаться в исходнике.
STALE = ["6,06&nbsp;%", "175,3", "161,7", "76,1&nbsp;₽", "455&nbsp;₽", "321&nbsp;329", "7,3&nbsp;%", "13,6&nbsp;%",
         "42,4 раза", "−142,6", "−181,3", "+285,4", "+769,4", "−25,8&nbsp;%", "месяц 55", "+11,7&nbsp;млн",
         "+73,8", "+335,5", "245 тестов", "788 из 788", "935&nbsp;251", "52,9", "76,5", "47,4&nbsp;млн", "«мостик»", "FTP"]


def check_numbers(md: str) -> list[str]:
    import json

    d = json.loads(FINMODEL.read_text(encoding="utf-8"))
    problems = []
    checks = number_checks(d)
    for what, frag in checks:
        if frag not in md:
            problems.append(f"число не совпадает с finmodel-data.json ({what}): нет «{frag}»")
    for st in STALE:
        if st in md:
            problems.append(f"устаревшее число или термин: «{st}»")
    print(f"Числа финмодели: проверено фрагментов {len(checks)}, расхождений {len([p for p in problems if p.startswith('число')])}; "
          f"устаревших значений {len([p for p in problems if p.startswith('устаревшее')])}")
    return problems


# ---------------------------------------------------------------- проверки

LOCAL_PATTERNS = [
    re.compile(r"file://", re.I),
    re.compile(r"[A-Za-z]:\\"),
    re.compile(r"/(?:c|Users|home|tmp)/", re.I),
    re.compile(r"\.\./"),
    re.compile(r"AppData", re.I),
]
FORBIDDEN_WORDS = re.compile(r"\b(TBD|TODO|заполняется|после сбора)\b|\[дата\]|\[даты\]", re.I)


def check_pdf(pdf_path: Path, min_pages: int = 15, max_pages: int = 40) -> list[str]:
    import pymupdf

    problems = []
    doc = pymupdf.open(str(pdf_path))
    meta = doc.metadata
    if meta.get("author") != AUTHOR:
        problems.append(f"автор в метаданных: {meta.get('author')!r}")
    if not (meta.get("title") or "").startswith("Финкалендарь"):
        problems.append(f"заголовок в метаданных: {meta.get('title')!r}")
    if not (min_pages <= doc.page_count <= max_pages):
        problems.append(f"страниц {doc.page_count}, ожидалось {min_pages}–{max_pages}")
    toc = doc.get_toc()
    if len([t for t in toc if t[0] == 1]) < 7:
        problems.append(f"в оглавлении {len(toc)} пунктов, разделов верхнего уровня меньше 7")
    text = "".join(p.get_text() for p in doc)
    for pat in LOCAL_PATTERNS:
        m = pat.search(text)
        if m:
            problems.append(f"локальный путь в тексте: «{text[max(0, m.start()-30):m.end()+30]}»")
    m = FORBIDDEN_WORDS.search(text)
    if m:
        problems.append(f"запрещённое слово: «{m.group(0)}»")
    uris = 0
    for page in doc:
        for ln in page.get_links():
            if ln.get("kind") == pymupdf.LINK_URI:
                uris += 1
                if not re.match(r"^https?://", ln.get("uri", "")):
                    problems.append(f"ссылка не на интернет-адрес: {ln.get('uri')}")
            elif ln.get("kind") == pymupdf.LINK_LAUNCH:
                problems.append(f"ссылка на файл: {ln.get('file')}")
    if uris < 15:
        problems.append(f"внешних ссылок в PDF {uris}, ожидалось не меньше 15")
    doc.close()
    return problems


def summary(pdf_path: Path) -> str:
    import pymupdf

    doc = pymupdf.open(str(pdf_path))
    toc = doc.get_toc()
    uris = sum(1 for p in doc for ln in p.get_links() if ln.get("kind") == pymupdf.LINK_URI)
    res = (f"PDF: {pdf_path.relative_to(ROOT).as_posix()} — страниц {doc.page_count}, пунктов оглавления {len(toc)} "
           f"(разделов {len([t for t in toc if t[0] == 1])}), внешних ссылок {uris}, "
           f"размер {pdf_path.stat().st_size // 1024} КБ, автор «{doc.metadata.get('author')}»")
    doc.close()
    return res


def main() -> int:
    ap = argparse.ArgumentParser(description="Сборка сводного PDF аналитики")
    ap.add_argument("--html-only", action="store_true")
    ap.add_argument("--check", action="store_true", help="только проверки готового PDF")
    args = ap.parse_args()
    try:
        if not args.check:
            doc, conv = build_html()
            OUT_HTML.write_text(doc, encoding="utf-8", newline="\n")
            print(f"HTML: {OUT_HTML.relative_to(ROOT).as_posix()} — {len(doc) // 1024} КБ, "
                  f"картинок {len(conv.images)}, внешних ссылок {len(conv.links)}, разделов {len([t for t in conv.toc if t[0] == 2])}")
            if args.html_only:
                return 0
            render_pdf(OUT_HTML, OUT_PDF)
            # второй проход: номера страниц в содержании
            pages = locate_headings(OUT_PDF, conv.toc)
            for _ in range(3):
                doc, conv = build_html(pages)
                OUT_HTML.write_text(doc, encoding="utf-8", newline="\n")
                render_pdf(OUT_HTML, OUT_PDF)
                again = locate_headings(OUT_PDF, conv.toc)
                if again == pages:
                    break
                pages = again
            else:
                raise BuildError("номера страниц в содержании не сошлись за 3 прохода")
            finish_pdf(OUT_PDF, conv.toc)
        problems = check_numbers(SRC.read_text(encoding="utf-8"))
        problems += check_pdf(OUT_PDF)
        print(summary(OUT_PDF))
        if problems:
            print("Проверки не пройдены:")
            for p in problems:
                print("  -", p)
            return 1
        print("Проверки пройдены: числа финмодели, метаданные, число страниц, оглавление, только интернет-ссылки, нет локальных путей")
        return 0
    except BuildError as e:
        print(f"Ошибка сборки: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
