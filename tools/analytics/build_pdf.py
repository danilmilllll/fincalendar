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
table.img-row img { max-height: 112mm; max-width: 100%; border-radius: 3mm; border: 0.3mm solid var(--line); }
figure { margin: 2mm 0 3mm; text-align:center; }
figure img { max-width: 100%; max-height: 120mm; border-radius: 3mm; border: 0.3mm solid var(--line); }
.note { background: var(--pale); border-left: 1.2mm solid var(--accent); padding: 2.4mm 3.5mm; margin: 2mm 0 3.5mm;
        border-radius: 0 2mm 2mm 0; font-size: 9.4pt; color: var(--deep); page-break-inside: avoid; }
.toc { page-break-after: always; }
.toc h2 { page-break-before: auto; break-before: auto; }
.toc ol { list-style: none; padding: 0; margin: 0; }
.toc li { display:flex; gap: 3mm; padding: 0.7mm 0; font-size: 9.6pt; border-bottom: 0.3mm dotted var(--line); }
.toc li.l3 { padding-left: 7mm; font-size: 8.8pt; color: var(--muted); }
.toc a { color: inherit; word-break: normal; }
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


def build_html() -> tuple[str, Converter]:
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
    toc_items = "".join(
        f'<li class="l{lvl}"><a href="#{hid}">{esc(t) if "&" not in t else t}</a></li>'
        for lvl, t, hid in conv.toc)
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
            finish_pdf(OUT_PDF, conv.toc)
        problems = check_pdf(OUT_PDF)
        print(summary(OUT_PDF))
        if problems:
            print("Проверки не пройдены:")
            for p in problems:
                print("  -", p)
            return 1
        print("Проверки пройдены: метаданные, число страниц, оглавление, только интернет-ссылки, нет локальных путей")
        return 0
    except BuildError as e:
        print(f"Ошибка сборки: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
