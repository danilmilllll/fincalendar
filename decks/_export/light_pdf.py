"""Облегчённая копия PDF презентации для форм с ограничением размера файла.

  python -X utf8 decks/_export/light_pdf.py --only project     # decks/project/deck.pdf → decks/project/deck-light.pdf

Что меняется: размытые фоновые подложки шире 1500 px уменьшаются вдвое (сохраняя прозрачность),
скриншоты MVP без прозрачности перекодируются в JPEG (качество 85). Текст, векторные элементы,
метаданные и число страниц не меняются. Основной deck.pdf остаётся без изменений.
Запускать после экспорта: python -X utf8 decks/_export/build_pptx.py --only <колода> --pdf
"""
import argparse
import io
import json
import sys
from pathlib import Path

import pymupdf
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
BIG_PX = 1500          # подложки шире — уменьшаем вдвое
JPEG_QUALITY = 85


def lighten(src: Path, out: Path) -> dict:
    doc = pymupdf.open(src)
    done = {}
    for page in doc:
        for img in page.get_images(full=True):
            xref, smask, w, h = img[0], img[1], img[2], img[3]
            if xref in done:
                continue
            if w >= BIG_PX:
                base = pymupdf.Pixmap(doc, xref)
                pix = pymupdf.Pixmap(base, pymupdf.Pixmap(doc, smask)) if smask else base
                pix.shrink(1)
                page.replace_image(xref, pixmap=pix)
                done[xref] = "shrink"
            elif smask == 0 and w <= 1000:
                pix = pymupdf.Pixmap(doc, xref)
                if pix.alpha or pix.colorspace is None or pix.colorspace.n != 3:
                    pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
                    if pix.alpha:
                        pix = pymupdf.Pixmap(pix, 0)
                im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
                buf = io.BytesIO()
                im.save(buf, "JPEG", quality=JPEG_QUALITY, optimize=True)
                page.replace_image(xref, stream=buf.getvalue())
                done[xref] = "jpeg"
    pages = len(doc)
    doc.save(out, garbage=4, deflate=True)
    return {"src": str(src.relative_to(ROOT)), "out": str(out.relative_to(ROOT)), "pages": pages,
            "src_mb": round(src.stat().st_size / 1e6, 2), "out_mb": round(out.stat().st_size / 1e6, 2),
            "shrunk": sum(v == "shrink" for v in done.values()), "jpeg": sum(v == "jpeg" for v in done.values())}


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--only", default="project", help="папка колоды в decks/")
    args = ap.parse_args()
    src = ROOT / "decks" / args.only / "deck.pdf"
    if not src.exists():
        print(f"нет файла {src.relative_to(ROOT)}: сначала экспорт с --pdf", file=sys.stderr)
        sys.exit(2)
    print(json.dumps(lighten(src, src.with_name("deck-light.pdf")), ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
