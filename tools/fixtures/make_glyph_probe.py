#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Проба устойчивости разбора к способу записи PDF: те же выписки и те же эталоны, другой файл.

Для каждой PDF-выписки с эталоном (*.truth.json) в папке собираются три производных файла:
    <имя>--g.pdf     каждый символ — отдельный фрагмент текста тем же шрифтом, фрагменты в случайном порядке;
    <имя>--gr.pdf    то же, страницы сохранены повёрнутыми: нечётные на 90°, чётные на 270°;
    <имя>--r180.pdf  исходный файл, страницы сохранены перевёрнутыми (/Rotate 180).
Эталон копируется без изменений: разбор должен опираться на координаты текста, а не на порядок
его записи в файле и не на поворот страницы.

Пропускаются: негативные примеры, PDF с паролем, файлы с уже повёрнутыми страницами и главный пример
(он напечатан браузером другими шрифтами — пересборка шрифтом DejaVu изменила бы ширину букв).

Запуск из корня репозитория:
    python -X utf8 tools/fixtures/make_glyph_probe.py <папка с выписками> <папка результата> [--seed 1]
    node tools/statement-cli.mjs --eval <папка результата> --summary

Нужно: PyMuPDF (pymupdf), шрифты DejaVu из matplotlib — как у make_statements.py.
"""
import argparse
import json
import random
import sys
from pathlib import Path

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_statements as ms  # noqa: E402  (шрифты DejaVu основного генератора)


def font_key(name):
    n = name.lower()
    if 'mono' in n:
        return 'm'
    if 'bold' in n:
        return 'b'
    return 'r'


def per_glyph(src, dst, fonts, rnd, rotate):
    """Каждый символ — отдельный фрагмент в случайном порядке; rotate — поворот нечётных страниц (0 — без поворота)."""
    with pymupdf.open(str(src)) as doc:
        out = pymupdf.open()
        for i, page in enumerate(doc):
            new = out.new_page(width=page.rect.width, height=page.rect.height)
            chars = []
            for block in page.get_text('rawdict')['blocks']:
                for line in block.get('lines', []):
                    if abs(line['dir'][1]) > 0.01:
                        continue  # текст под углом (водяной знак) не переносим
                    for span in line['spans']:
                        key = font_key(span['font'])
                        for c in span['chars']:
                            if c['c'].strip():
                                chars.append((c['origin'], c['c'], span['size'], key))
            rnd.shuffle(chars)
            tw = pymupdf.TextWriter(new.rect)
            for (x, y), ch, size, key in chars:
                tw.append((x, y), ch, font=fonts[key], fontsize=size)
            tw.write_text(new)
            if rotate:
                new.set_rotation(rotate if i % 2 == 0 else 360 - rotate)
        out.subset_fonts()
        out.save(str(dst), garbage=3, deflate=True)
        out.close()


def upside_down(src, dst):
    with pymupdf.open(str(src)) as doc:
        for page in doc:
            page.set_rotation(180)
        doc.save(str(dst), garbage=3, deflate=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src')
    ap.add_argument('out')
    ap.add_argument('--seed', type=int, default=1)
    a = ap.parse_args()
    src, out = Path(a.src), Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    fonts = {k: pymupdf.Font(fontfile=str(ms.font_dir() / f)) for k, f in ms.FONT_FILES.items()}
    made = []
    for n, truth_path in enumerate(sorted(src.glob('*.truth.json'))):
        truth = json.loads(truth_path.read_text(encoding='utf8'))
        name = truth.get('file', '')
        if (not name.endswith('.pdf') or (truth.get('expect') or {}).get('ok') is False
                or truth.get('password') or name.startswith('story-')):
            continue
        with pymupdf.open(str(src / name)) as doc:
            if doc.needs_pass or any(p.rotation for p in doc):
                continue
        for tag in ('g', 'gr', 'r180'):
            dst = out / f'{name[:-4]}--{tag}.pdf'
            if tag == 'r180':
                upside_down(src / name, dst)
            else:
                per_glyph(src / name, dst, fonts, random.Random(a.seed * 100003 + n * 7 + len(tag)), 90 if tag == 'gr' else 0)
            t = dict(truth, file=dst.name)
            (out / f'{dst.stem}.truth.json').write_text(json.dumps(t, ensure_ascii=False, indent=1), encoding='utf8')
            made.append(dst.name)
    print(f'{len(made)} файлов в {out}')


if __name__ == '__main__':
    main()
