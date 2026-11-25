"""Типографика Финкалендаря: проверка и безопасная правка неразрывных пробелов.

  python -X utf8 qa/tools/typo.py --check                     # отчёт по .md и .html всего репозитория
  python -X utf8 qa/tools/typo.py --fix                       # правка всех .md (HTML только проверяется)
  python -X utf8 qa/tools/typo.py --fix docs/ux research      # правка только своих файлов и папок
  python -X utf8 qa/tools/typo.py --check docs/04-demo-spec.md

Почему так: некоторые редакторы и инструменты записи теряют символ U+00A0, поэтому в .md неразрывный
пробел пишется сущностью &nbsp; (правило проекта). --fix вне блоков кода и `кода` ставит &nbsp; вместо
обычного пробела между цифрой (или шаблоном {…}) и ₽ / %, после «№» перед цифрой или заглавной буквой
(«№&nbsp;12», «№&nbsp;ПГ/24198-6-1», «[№&nbsp;N]»), внутри разрядов числа
перед ₽ / млн / млрд / трлн / тыс; уже стоящие U+00A0 и &nbsp; не трогает. В HTML правки делать нельзя
вслепую (там код), поэтому для HTML выводятся только места в видимом тексте: обычный пробел перед ₽ и %,
после «№» и прямые кавычки.

Правило для «№» не применяется к файлам из NUMSIGN_SKIP: там «№ 000123» — часть примеров входных данных
(выписки банков пишут номер так), и менять пробел в них нельзя.
"""
import argparse, html, pathlib, re, sys
from html.parser import HTMLParser

ROOT = pathlib.Path(__file__).resolve().parents[2]
NB = " "
MD_GLOBS = ["README.md", "docs/**/*.md", "research/**/*.md", "app/**/*.md", "decks/**/*.md", "qa/**/*.md"]
HTML_FILES = ["app/index.html", "decks/project/index.html", "decks/product/index.html", "decks/evidence/index.html"]
NB_OUT = "&nbsp;"  # что ставит --fix в .md
# «№» в примерах входных данных (паспорт «серия 45 99 № 000123», «договор № 14/2026-К») — как в выписках банков
NUMSIGN_SKIP = {"docs/security/pii-redaction-spec.md"}

UNIT = r"(?:₽|руб|млн|млрд|трлн|тыс)"
RE_GROUPS = re.compile(r"(?<![\d.,])\d{1,3}(?:[  ]\d{3})+(?=(?:,\d+)?(?:[  ]|&nbsp;)?" + UNIT + ")")
RE_RUB = re.compile(r"(\d|[−-]\d*|\})[ ](₽)")
RE_PCT = re.compile(r"(\d|\})[ ](%)")
# после «№» — номер: цифра или заглавная буква (реквизиты «№ ПГ/24198-6-1», шаблон «[№ N]»); «№ п/п» не трогаем
RE_NUMSIGN = re.compile(r"(№)[ ](?=[\dA-ZА-ЯЁ])")
RE_STRAIGHT = re.compile(r'"[А-Яа-яЁё][^"\n]{0,80}"')


def split_code(text):
    """Делит markdown на куски (is_code, chunk): блоки ``` и `inline`."""
    parts, pos = [], 0
    for m in re.finditer(r"```.*?```|`[^`\n]*`", text, flags=re.S):
        parts.append((False, text[pos:m.start()])); parts.append((True, m.group(0))); pos = m.end()
    parts.append((False, text[pos:]))
    return parts


def rel_of(p):
    return p.relative_to(ROOT).as_posix()


def fix_prose(s, numsign=True):
    s = RE_GROUPS.sub(lambda m: m.group(0).replace(" ", NB_OUT), s)
    s = RE_RUB.sub(lambda m: m.group(1) + NB_OUT + m.group(2), s)
    s = RE_PCT.sub(lambda m: m.group(1) + NB_OUT + m.group(2), s)
    if numsign:
        s = RE_NUMSIGN.sub(lambda m: m.group(1) + NB_OUT, s)
    return s


def wanted(p, only):
    """Файл входит в выбор: пустой выбор — все файлы; иначе файл или папка из аргументов."""
    if not only:
        return True
    rp = p.resolve()
    return any(rp == o or o in rp.parents for o in only)


def md_files(only=()):
    seen = set()
    for g in MD_GLOBS:
        for p in ROOT.glob(g):
            if p.is_file() and p not in seen and "node_modules" not in p.parts and wanted(p, only):
                seen.add(p); yield p


def check_md(p):
    issues = []
    text = p.read_text(encoding="utf-8")
    rules = [(RE_RUB, "обычный пробел перед ₽"), (RE_PCT, "обычный пробел перед %"), (RE_STRAIGHT, "прямые кавычки")]
    if rel_of(p) not in NUMSIGN_SKIP:
        rules.append((RE_NUMSIGN, "обычный пробел после «№»"))
    for code, chunk in split_code(text):
        if code:
            continue
        for rx, name in rules:
            for m in rx.finditer(chunk):
                issues.append(f"{name}: …{chunk[max(0, m.start() - 20):m.end() + 5].strip()}…")
    return issues


class TextCollector(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False); self.skip = 0; self.chunks = []
    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "template"): self.skip += 1
    def handle_endtag(self, tag):
        if tag in ("script", "style", "template") and self.skip: self.skip -= 1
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
    for rx, name in ((RE_RUB, "обычный пробел перед ₽"), (RE_PCT, "обычный пробел перед %"), (RE_NUMSIGN, "обычный пробел после «№»")):
        for m in rx.finditer(text):
            issues.append(f"{name}: …" + text[max(0, m.start() - 25):m.end() + 3].replace("\n", " ") + "…")
    for m in RE_STRAIGHT.finditer(text):
        issues.append("прямые кавычки: " + m.group(0)[:60])
    return issues


def main():
    ap = argparse.ArgumentParser(); g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--check", action="store_true"); g.add_argument("--fix", action="store_true")
    ap.add_argument("paths", nargs="*", help="файлы или папки (от корня репозитория); без них — весь репозиторий")
    a = ap.parse_args()
    only = []
    for x in a.paths:
        p = (ROOT / x).resolve()
        if not p.exists():
            print(f"нет такого пути: {x}"); sys.exit(2)
        only.append(p)
    total = 0
    for p in sorted(md_files(only)):
        rel = p.relative_to(ROOT)
        if a.fix:
            raw = p.read_bytes().decode("utf-8")
            numsign = rel_of(p) not in NUMSIGN_SKIP
            new = "".join(chunk if code else fix_prose(chunk, numsign) for code, chunk in split_code(raw))
            if new != raw:
                p.write_bytes(new.encode("utf-8")); print(f"исправлен: {rel}")
        iss = check_md(p)
        if iss:
            total += len(iss); print(f"\n{rel}: {len(iss)}"); [print("  -", i) for i in iss[:15]]
    for f in HTML_FILES:
        p = ROOT / f
        if not wanted(p, only):
            continue
        if not p.exists():
            print(f"\n{f}: нет файла"); continue
        iss = check_html(p)
        if iss:
            total += len(iss); print(f"\n{f}: {len(iss)}"); [print("  -", i) for i in iss[:15]]
    print(f"\nИтого замечаний: {total}")


if __name__ == "__main__":
    main()
