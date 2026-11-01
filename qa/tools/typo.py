"""Типографика Финкалендаря: проверка и безопасная правка неразрывных пробелов.

  python -X utf8 qa/tools/typo.py --check        # отчёт по .md и .html
  python -X utf8 qa/tools/typo.py --fix          # правка .md (HTML только проверяется)

Почему так: некоторые редакторы при сохранении заменяют U+00A0 обычным пробелом, поэтому в тексте
стоят сущности &nbsp;. В .md они превращаются в настоящий U+00A0 (вне блоков кода и `кода`),
и обычный пробел заменяется неразрывным: между цифрой и ₽ / %, внутри разрядов числа перед
₽ / млн / млрд / трлн / тыс. В HTML правки делать нельзя вслепую (там код), поэтому для HTML
выводятся только места в видимом тексте, где перед ₽ стоит обычный пробел, и прямые кавычки.
"""
import argparse, html, pathlib, re, sys
from html.parser import HTMLParser

ROOT = pathlib.Path(__file__).resolve().parents[2]
NB = " "
MD_GLOBS = ["README.md", "docs/**/*.md", "research/**/*.md", "demo/**/*.md", "decks/**/*.md", "qa/**/*.md"]
HTML_FILES = ["demo/index.html", "decks/product/index.html", "decks/evidence/index.html"]

UNIT = r"(?:₽|руб|млн|млрд|трлн|тыс)"
RE_GROUPS = re.compile(r"(?<![\d.,])\d{1,3}(?:[  ]\d{3})+(?=(?:,\d+)?[  ]?" + UNIT + ")")
RE_RUB = re.compile(r"(\d|[−-]\d*|\})[ ](₽)")
RE_PCT = re.compile(r"(\d)[ ](%)")
RE_STRAIGHT = re.compile(r'"[А-Яа-яЁё][^"\n]{0,80}"')


def split_code(text):
    """Делит markdown на куски (is_code, chunk): блоки ``` и `inline`."""
    parts, pos = [], 0
    for m in re.finditer(r"```.*?```|`[^`\n]*`", text, flags=re.S):
        parts.append((False, text[pos:m.start()])); parts.append((True, m.group(0))); pos = m.end()
    parts.append((False, text[pos:]))
    return parts


def fix_prose(s):
    s = s.replace("&nbsp;", NB)
    s = RE_GROUPS.sub(lambda m: m.group(0).replace(" ", NB), s)
    s = RE_RUB.sub(lambda m: m.group(1) + NB + m.group(2), s)
    s = RE_PCT.sub(lambda m: m.group(1) + NB + m.group(2), s)
    return s


def md_files():
    seen = set()
    for g in MD_GLOBS:
        for p in ROOT.glob(g):
            if p.is_file() and p not in seen and "node_modules" not in p.parts:
                seen.add(p); yield p


def check_md(p):
    issues = []
    text = p.read_text(encoding="utf-8")
    for code, chunk in split_code(text):
        if code:
            continue
        for rx, name in ((RE_RUB, "обычный пробел перед ₽"), (RE_PCT, "обычный пробел перед %"), (RE_STRAIGHT, "прямые кавычки")):
            for m in rx.finditer(chunk):
                issues.append(f"{name}: …{chunk[max(0, m.start() - 20):m.end() + 5].strip()}…")
        if "&nbsp;" in chunk:
            issues.append(f"сущностей &nbsp;: {chunk.count('&nbsp;')} (будут заменены на U+00A0)")
    return issues


class TextCollector(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False); self.skip = 0; self.chunks = []
    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"): self.skip += 1
    def handle_endtag(self, tag):
        if tag in ("script", "style") and self.skip: self.skip -= 1
    def handle_data(self, data):
        if not self.skip: self.chunks.append(data)
    def handle_entityref(self, name):
        if not self.skip: self.chunks.append(html.unescape(f"&{name};"))
    def handle_charref(self, name):
        if not self.skip: self.chunks.append(html.unescape(f"&#{name};"))


def check_html(p):
    tc = TextCollector(); tc.feed(p.read_text(encoding="utf-8"))
    text = "".join(tc.chunks)
    issues = []
    for m in RE_RUB.finditer(text):
        issues.append("обычный пробел перед ₽: …" + text[max(0, m.start() - 25):m.end()].replace("\n", " ") + "…")
    for m in RE_STRAIGHT.finditer(text):
        issues.append("прямые кавычки: " + m.group(0)[:60])
    return issues


def main():
    ap = argparse.ArgumentParser(); g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--check", action="store_true"); g.add_argument("--fix", action="store_true")
    a = ap.parse_args()
    total = 0
    for p in sorted(md_files()):
        rel = p.relative_to(ROOT)
        if a.fix:
            raw = p.read_bytes().decode("utf-8")
            new = "".join(chunk if code else fix_prose(chunk) for code, chunk in split_code(raw))
            if new != raw:
                p.write_bytes(new.encode("utf-8")); print(f"исправлен: {rel}")
        iss = check_md(p)
        if iss:
            total += len(iss); print(f"\n{rel}: {len(iss)}"); [print("  -", i) for i in iss[:15]]
    for f in HTML_FILES:
        p = ROOT / f
        if not p.exists():
            print(f"\n{f}: нет файла"); continue
        iss = check_html(p)
        if iss:
            total += len(iss); print(f"\n{f}: {len(iss)}"); [print("  -", i) for i in iss[:15]]
    print(f"\nИтого замечаний: {total}")


if __name__ == "__main__":
    main()
