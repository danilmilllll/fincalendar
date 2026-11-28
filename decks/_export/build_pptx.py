"""Экспорт презентаций Финкалендаря: PDF (печать Chrome) и упрощённый редактируемый PPTX.

Запуск из корня репозитория (Python 3.13, python-pptx 1.0.2, playwright с системным Chrome):

  python -X utf8 decks/_export/build_pptx.py                  # decks/product/deck.pptx и decks/evidence/deck.pptx
  python -X utf8 decks/_export/build_pptx.py --pdf            # плюс deck.pdf: qa/tools/shoot.py --pdf и сжатие без потерь
  python -X utf8 decks/_export/build_pptx.py --only product   # одна презентация
  python -X utf8 decks/_export/build_pptx.py --check          # только проверить готовые deck.pptx / deck.pdf
  python -X utf8 decks/_export/build_pptx.py --preview DIR    # PNG-превью PPTX (свой SVG-рендер, не PowerPoint)

Как устроено:
  1. Chrome открывает decks/<name>/index.html в режиме печати — так же, как для PDF, — ждёт шрифт Manrope
     и для каждого <section class="slide"> снимает геометрию: карточки и плашки (фон, градиент, рамка,
     скругление, тень), декоративные ::before/::after, текстовые блоки с теми же переносами строк,
     что в браузере, Финика и встроенные SVG. Текст берётся из DOM, поэтому не расходится с HTML.
  2. python-pptx строит слайды 13,333 × 7,5 дюйма: 1 px канвы 1920×1080 = 6350 EMU, кегль px / 2 = pt.
     Фон — радиальный градиент, стекло — полупрозрачные скруглённые прямоугольники, текст — надписи
     Manrope (если шрифта нет, PowerPoint подставит Arial: в файле записан PANOSE Arial), Финик — PNG
     из assets/mascot/png/, встроенный график — PNG, заметки спикера — из decks/<name>/notes.md.
  3. Проверка: файл открывается заново, 11 слайдов, у каждого есть заметки и непустой текст,
     все картинки на месте, все слова слайда из HTML есть на слайде PPTX.

Упрощения PPTX по сравнению с HTML: нет размытия под стеклом (backdrop-filter) и бликов кромки,
нет анимаций, кромки и тени — штатные эффекты PowerPoint, переносы строк зафиксированы как в браузере
(разрывы строк внутри абзаца), пометки «условно» внутри фразы — цветным текстом без плашки.
"""
from __future__ import annotations

import argparse
import base64
import html
import io
import json
import math
import os
import re
import subprocess
import sys
from pathlib import Path

from lxml import etree
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.oxml.ns import qn
from pptx.util import Emu, Pt

ROOT = Path(__file__).resolve().parents[2]
DECKS = ("product", "evidence", "project")
AUTHOR = "Команда Kaizen"
LOCAL_PATH = re.compile(r"file://|[A-Za-z]:\\|[A-Za-z]:/|/Users/|\\Users\\|/home/")
EMU_PX = 6350                      # 12 192 000 EMU / 1920 px
SLIDE_W, SLIDE_H = 1920, 1080
FONT = "Manrope"
# PANOSE и семейство Arial: если Manrope не установлен, PowerPoint по ним подставит Arial
FONT_ATTRS = {"panose": "020B0604020202020204", "pitchFamily": "34", "charset": "0"}
STRIP_CHARS = dict.fromkeys(map(ord, "\u2060\u200b\u00ad\ufeff"))   # нулевой ширины — в PPTX не нужны
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"

# ---------------------------------------------------------------------------------------------
# 1. Снятие геометрии в Chrome
# ---------------------------------------------------------------------------------------------
JS_EXTRACT = r"""
(idx) => {
  const slides = Array.from(document.querySelectorAll('.deck > section.slide'));
  const slide = slides[idx];
  const S = slide.getBoundingClientRect();
  const items = [], warns = [], styles = [], styleIdx = new Map();
  const hideCss = document.createElement('style');
  hideCss.textContent = '[data-xps="before"]::before,[data-xps="after"]::after{display:none !important}';
  document.head.appendChild(hideCss);
  let order = 0;
  const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
  const gcs = (el, p) => getComputedStyle(el, p || null);
  const TRANSPARENT = c => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);
  const clsOf = el => (el && el.getAttribute && el.getAttribute('class')) || '';
  const rotOf = cs => {
    const t = cs.transform;
    if (!t || t === 'none') return 0;
    const m = /matrix\(([^)]+)\)/.exec(t);
    if (!m) return 0;
    const v = m[1].split(',').map(parseFloat);
    return Math.atan2(v[1], v[0]) * 180 / Math.PI;
  };
  const cumRot = el => { let a = 0; for (let e = el; e && e !== slide; e = e.parentElement) a += rotOf(gcs(e)); return a; };
  const opOf = el => { let o = 1; for (let e = el; e && e !== slide; e = e.parentElement) o *= num(gcs(e).opacity); return o; };
  const zOf = el => { let z = 0; for (let e = el; e && e !== slide; e = e.parentElement) { const c = gcs(e); if (c.position !== 'static' && c.zIndex !== 'auto') z = parseInt(c.zIndex, 10) || 0; } return z; };
  const geoOf = el => {
    const r = el.getBoundingClientRect();
    const rot = cumRot(el);
    if (Math.abs(rot) > 0.05) {
      const w = el.offsetWidth || r.width, h = el.offsetHeight || r.height;
      return {x: r.left + r.width / 2 - S.left - w / 2, y: r.top + r.height / 2 - S.top - h / 2, w, h, rot};
    }
    return {x: r.left - S.left, y: r.top - S.top, w: r.width, h: r.height, rot: 0};
  };
  const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
  const visual = cs => {
    const clipText = cs.backgroundClip === 'text' || cs.webkitBackgroundClip === 'text';
    const hasBg = !clipText && !TRANSPARENT(cs.backgroundColor);
    const hasImg = !clipText && !!cs.backgroundImage && cs.backgroundImage !== 'none';
    const bw = SIDES.map(s => /none|hidden/.test(cs['border' + s + 'Style']) ? 0 : num(cs['border' + s + 'Width']));
    const bc = SIDES.map(s => cs['border' + s + 'Color']);
    const bs = SIDES.map(s => cs['border' + s + 'Style']);
    const hasBorder = bw.some((w, i) => w > 0 && !TRANSPARENT(bc[i]));
    return {hasBg, hasImg, hasBorder, bw, bc, bs};
  };
  const radOf = (cs, w, h) => ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius']
    .map(k => { const v = String(cs[k]).split(' ')[0]; return v.endsWith('%') ? num(v) / 100 * Math.min(w, h) : num(v); });
  const isEll = cs => { const v = String(cs.borderTopLeftRadius).split(' ')[0]; return v.endsWith('%') && num(v) >= 50; };
  const pushBox = (cs, geo, z, op, cls) => {
    const v = visual(cs);
    if (!(v.hasBg || v.hasImg || v.hasBorder)) return false;
    if (geo.w < 0.5 || geo.h < 0.5) return false;
    const blur = /blur\(([\d.]+)px\)/.exec(cs.filter || '');
    items.push({t: 'box', z, o: order++, x: geo.x, y: geo.y, w: geo.w, h: geo.h, rot: geo.rot, op,
      bg: v.hasBg ? cs.backgroundColor : null, img: v.hasImg ? cs.backgroundImage : null,
      bw: v.bw, bc: v.bc, bs: v.bs, rad: radOf(cs, geo.w, geo.h), ell: isEll(cs),
      shadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow : null, blur: blur ? num(blur[1]) : 0, cls});
    return true;
  };

  // --- стили текста -------------------------------------------------------------------------
  const styleOf = (el, over) => {
    const c = gcs(el);
    let color = c.color, grad = null;
    const fill = c.webkitTextFillColor;
    if (fill && TRANSPARENT(fill)) {
      for (let e = el; e && e !== slide; e = e.parentElement) {
        const ec = gcs(e);
        if (ec.backgroundClip === 'text' || ec.webkitBackgroundClip === 'text') { grad = ec.backgroundImage; break; }
      }
    } else if (fill && fill !== color) color = fill;
    const a = el.closest('a[href]');
    const st = Object.assign({color, grad, size: num(c.fontSize), weight: parseInt(c.fontWeight, 10) || 400,
      italic: c.fontStyle === 'italic', ls: c.letterSpacing === 'normal' ? 0 : num(c.letterSpacing),
      ul: /underline/.test(c.textDecorationLine), href: a ? a.getAttribute('href') : null,
      op: opOf(el), upper: c.textTransform === 'uppercase'}, over || {});
    const key = JSON.stringify(st);
    if (!styleIdx.has(key)) { styleIdx.set(key, styles.length); styles.push(st); }
    return styleIdx.get(key);
  };
  const lhOf = el => { const c = gcs(el); return c.lineHeight === 'normal' ? 0 : num(c.lineHeight); };

  // --- символы абзаца с реальными координатами ---------------------------------------------------
  const collect = (node, recs) => {
    if (node.nodeType === 3) {
      const el = node.parentElement, st = styleOf(el), lh = lhOf(el), txt = node.data;
      const rg = document.createRange();
      for (let i = 0; i < txt.length; i++) {
        let j = i + 1;
        const code = txt.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF && i + 1 < txt.length) j = i + 2;
        rg.setStart(node, i); rg.setEnd(node, j);
        const rs = rg.getClientRects();
        let ch = txt.slice(i, j);
        i = j - 1;
        if (!rs.length) continue;
        const r = rs[rs.length - 1];
        if (r.height === 0) continue;
        if (/^[\s]$/.test(ch) && ch !== '\u00a0') ch = ' ';
        recs.push({ch, x: r.left - S.left, y: r.top - S.top, w: r.width, h: r.height, st, lh});
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node, cs = gcs(el);
    if (cs.display === 'none' || el.tagName === 'X-PS') return;
    if (el.tagName === 'BR') { recs.push({br: true}); return; }
    if (/^inline-/.test(cs.display)) {
      if (el.classList.contains('lvl')) {              // уровни ●●○ — символами того же цвета
        const dots = Array.from(el.children), r = el.getBoundingClientRect(), n = dots.length || 3;
        dots.forEach((d, k) => {
          const dcs = gcs(d), on = !TRANSPARENT(dcs.backgroundColor) && dcs.backgroundColor !== 'rgba(255, 255, 255, 0.18)';
          const filled = (el.classList.contains('l3') ? 3 : el.classList.contains('l2') ? 2 : 1) > k;
          const color = filled ? dcs.backgroundColor : dcs.borderTopColor;
          recs.push({ch: filled ? '●' : '○', x: r.left - S.left + k * r.width / n, y: r.top - S.top, w: r.width / n, h: r.height,
            st: styleOf(el.parentElement, {color, weight: 400}), lh: lhOf(el.parentElement)});
        });
        recs.push({ch: ' ', x: r.right - S.left, y: r.top - S.top, w: 4, h: r.height, st: styleOf(el.parentElement), lh: lhOf(el.parentElement)});
        return;
      }
      if (!el.textContent.trim()) { warns.push('пропущено украшение в строке: ' + el.tagName.toLowerCase() + '.' + clsOf(el)); return; }
      // плашка внутри фразы становится цветным текстом: пробелы по краям вместо её полей
      const r = el.getBoundingClientRect(), st0 = styleOf(el.parentElement), lh0 = lhOf(el.parentElement);
      const prev = recs.length ? recs[recs.length - 1] : null;
      if (prev && !prev.br && prev.ch !== ' ' && prev.ch !== '\u00a0')
        recs.push({ch: ' ', x: r.left - S.left, y: r.top - S.top, w: 1, h: r.height, st: st0, lh: lh0, syn: 1});
      for (const c of el.childNodes) collect(c, recs);
      recs.push({ch: ' ', x: r.right - S.left, y: r.top - S.top, w: 1, h: r.height, st: st0, lh: lh0, syn: 1});
      return;
    }
    for (const c of el.childNodes) collect(c, recs);
  };
  const toLines = recs => {
    const lines = [];
    let cur = null, prev = null, force = false;
    for (const r of recs) {
      if (r.br) { force = true; continue; }
      const brk = !cur || force || (prev && r.x < prev.x - 1 && r.y > prev.y + 0.45 * Math.min(prev.h, r.h));
      if (brk) { cur = []; lines.push(cur); force = false; }
      cur.push(r); prev = r;
    }
    // искусственный пробел у плашки не нужен перед знаком препинания, после скобки и рядом с другим пробелом
    const drop = (L, k) => {
      const nx = L[k + 1], pv = L[k - 1];
      return (nx && (/^[.,;:!?)»…]/.test(nx.ch) || nx.ch === ' ')) || (pv && (/[(«]$/.test(pv.ch) || pv.ch === ' ' || pv.ch === '\u00a0'));
    };
    return lines.map(L => L.filter((r, k) => !(r.syn && drop(L, k)))).map(L => {
      let a = 0, b = L.length;
      while (a < b && L[a].ch === ' ') a++;
      while (b > a && L[b - 1].ch === ' ') b--;
      return L.slice(a, b);
    }).filter(L => L.length);
  };
  const contentBox = el => {
    const r = el.getBoundingClientRect(), c = gcs(el);
    return {l: r.left + num(c.borderLeftWidth) + num(c.paddingLeft) - S.left, r: r.right - num(c.borderRightWidth) - num(c.paddingRight) - S.left,
            t: r.top + num(c.borderTopWidth) + num(c.paddingTop) - S.top, b: r.bottom - num(c.borderBottomWidth) - num(c.paddingBottom) - S.top};
  };
  const alignOf = (container, anon, gx, gr, nLines) => {
    const c = gcs(container), ta = c.textAlign;
    if (ta === 'center') return 'c';
    if (ta === 'right' || ta === 'end') return 'r';
    if (nLines > 1) return 'l';      // многострочный текст заполняет блок — как в CSS, от левого края
    const v = visual(c), cb = contentBox(container);
    const shrink = Math.abs((cb.r - cb.l) - (gr - gx)) < 4;
    if (anon) {
      if (shrink && (v.hasBg || v.hasImg || v.hasBorder)) return 'c';
      if (/grid/.test(c.display) && (c.justifyItems === 'center' || c.justifyContent === 'center')) return 'c';
      if (/flex/.test(c.display)) {
        if (c.flexDirection.startsWith('row') && c.justifyContent === 'center') return 'c';
        if (c.flexDirection.startsWith('column') && c.alignItems === 'center') return 'c';
      }
      return 'l';
    }
    const p = container.parentElement;
    if (p && p !== slide.parentElement) {
      const pc = gcs(p);
      if (/flex|grid/.test(pc.display) && shrink) {
        const pb = contentBox(p), r = container.getBoundingClientRect(), L = r.left - S.left, R = r.right - S.left;
        const row = /flex/.test(pc.display) ? pc.flexDirection.startsWith('row') : false;
        if (row && Math.abs(R - pb.r) < 2 && L > pb.l + 2) return 'r';
        if (!row && /flex/.test(pc.display) && pc.alignItems === 'center' && Math.abs((L + R) / 2 - (pb.l + pb.r) / 2) < 2 && R - L < pb.r - pb.l - 2) return 'c';
        if (/grid/.test(pc.display) && (pc.justifyItems === 'center' || pc.placeItems === 'center') && Math.abs((L + R) / 2 - (pb.l + pb.r) / 2) < 2) return 'c';
      }
    }
    if (shrink && (v.hasBg || v.hasImg || v.hasBorder)) return 'c';
    return 'l';
  };
  const emitPara = (nodes, container, anon) => {
    const recs = [];
    for (const n of nodes) collect(n, recs);
    const lines = toLines(recs);
    if (!lines.length) return;
    let gx = Infinity, gr = -Infinity;
    const out = lines.map(L => {
      let t = Infinity, b = -Infinity, lh = 0, x0 = Infinity, x1 = -Infinity;
      const runs = [];
      for (const r of L) {
        t = Math.min(t, r.y); b = Math.max(b, r.y + r.h); lh = Math.max(lh, r.lh || r.h);
        x0 = Math.min(x0, r.x); x1 = Math.max(x1, r.x + r.w);
        const last = runs[runs.length - 1];
        if (last && last[1] === r.st) last[0] += r.ch; else runs.push([r.ch, r.st]);
      }
      gx = Math.min(gx, x0); gr = Math.max(gr, x1);
      return {runs, t, b, lh, x0, x1};
    });
    const cs = gcs(container);
    let bullet = null;
    if (!anon && cs.display === 'list-item' && cs.listStyleType !== 'none' && cs.listStyleType !== '') {
      const pad = num(gcs(container.parentElement).paddingLeft);
      bullet = {char: cs.listStyleType === 'circle' ? '◦' : cs.listStyleType === 'square' ? '▪' : '•', color: cs.color, indent: pad};
    }
    const align = alignOf(container, anon, gx, gr, out.length);
    // Запасной шрифт: если строка в Arial шире, чем в браузере (Manrope), PPTX поджимает межбуквенный
    // интервал этой строки (adj, px на знак), чтобы она не вылезла за карточку или в соседний столбец.
    const cb = contentBox(container);
    for (const L of out) {
      const wHtml = L.x1 - L.x0, wArial = arialWidth(L.runs);
      let room = 0;
      if (!anon) {
        if (align === 'l') room = cb.r - L.x1;
        else if (align === 'r') room = L.x0 - cb.l;
        else room = 2 * Math.min(L.x0 - cb.l, cb.r - L.x1);
      }
      const allowed = wHtml + Math.max(0, Math.min(room - 2, wHtml * 0.04));
      const chars = L.runs.reduce((a, r) => a + r[0].length, 0);
      L.arial = Math.round(wArial * 10) / 10;
      L.adj = wArial > allowed && chars > 1 ? -Math.min((wArial - allowed) / (chars - 1), styles[L.runs[0][1]].size * 0.08) : 0;
    }
    items.push({t: 'text', z: zOf(container), o: order++, align, gx, gr, lines: out, bullet,
      cls: clsOf(container) + ' ' + container.tagName.toLowerCase()});
  };
  const meas = document.createElement('span');
  meas.style.cssText = 'position:absolute;left:-20000px;top:0;white-space:pre;font-family:Arial;visibility:hidden;line-height:normal';
  document.body.appendChild(meas);
  const arialWidth = runs => {
    meas.textContent = '';
    for (const [t, sid] of runs) {
      const st = styles[sid], s = document.createElement('span');
      s.textContent = st.upper ? t.toUpperCase() : t;
      s.style.fontSize = st.size + 'px';
      s.style.fontWeight = st.weight >= 700 ? '700' : '400';
      s.style.fontStyle = st.italic ? 'italic' : 'normal';
      s.style.letterSpacing = st.ls + 'px';
      meas.appendChild(s);
    }
    return meas.getBoundingClientRect().width;
  };

  // --- псевдоэлементы: копия с теми же размерами, замер, удаление ---------------------------------
  const PS_PROPS = ['position', 'display', 'box-sizing', 'left', 'top', 'right', 'bottom', 'width', 'height',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
    'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
    'transform', 'transform-origin', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-self', 'order', 'vertical-align'];
  const pseudo = (el, which) => {
    const cs = gcs(el, which);
    const content = cs.content;
    if (!content || content === 'none' || content === 'normal' || cs.display === 'none') return;
    if (cs.webkitMaskImage && cs.webkitMaskImage !== 'none') return;         // кромка стекла (маска) — не переносится
    const owner = clsOf(el);
    if (['glass', 'screen', 'device'].some(c => el.classList.contains(c))) return;   // блики стекла и подсветка экрана — упрощаем
    const v = visual(cs);
    let text = '';
    if (/counter\(/.test(content)) text = String(Array.prototype.indexOf.call(el.parentElement.children, el) + 1);
    else { const m = /^"(.*)"$/.exec(content); if (m) text = m[1].trim(); }
    if (!(v.hasBg || v.hasImg || v.hasBorder) && !text) return;
    const ps = document.createElement('x-ps');
    for (const p of PS_PROPS) ps.style.setProperty(p, cs.getPropertyValue(p));
    // настоящий псевдоэлемент на время замера скрыт — копия встаёт ровно на его место, раскладка не сдвигается
    el.setAttribute('data-xps', which === '::before' ? 'before' : 'after');
    if (which === '::before') el.insertBefore(ps, el.firstChild); else el.appendChild(ps);
    const geo = geoOf(ps);
    ps.remove();
    el.removeAttribute('data-xps');
    const z = zOf(el), op = opOf(el) * num(cs.opacity);
    pushBox(cs, geo, z, op, owner + ' ' + which);
    if (text) {
      const st = styleOf(el, {color: cs.color, size: num(cs.fontSize), weight: parseInt(cs.fontWeight, 10) || 400});
      const lh = cs.lineHeight === 'normal' ? num(cs.fontSize) * 1.2 : num(cs.lineHeight);
      items.push({t: 'text', z, o: order++, align: 'c', box: {x: geo.x, y: geo.y, w: geo.w, h: geo.h},
        gx: geo.x, gr: geo.x + geo.w, lines: [{runs: [[text, st]], t: geo.y + (geo.h - lh) / 2, b: geo.y + (geo.h + lh) / 2, lh, x0: geo.x, x1: geo.x + geo.w}],
        bullet: null, cls: owner + ' ' + which});
    }
  };

  // --- обход DOM ----------------------------------------------------------------------------------
  const classify = n => {
    const c = gcs(n), d = c.display;
    if (d === 'none') return 'none';
    if (c.position === 'absolute' || c.position === 'fixed' || c.cssFloat !== 'none') return 'block';
    if (d === 'inline' || d === 'contents') return 'inline';
    if (/^inline-/.test(d)) return 'atom';
    return 'block';
  };
  const hasText = n => !!(n.textContent || '').trim();
  const walkInline = n => {
    for (const c of n.children) { const k = classify(c); if (k === 'atom' || k === 'block') walk(c); else if (k === 'inline') walkInline(c); }
  };
  const contentOf = (el, cs) => {
    const flexLike = /flex|grid/.test(cs.display);
    let seg = [];
    const flush = () => {
      if (!seg.length) return;
      const loose = seg.some(n => n.nodeType === 3 ? !!n.data.trim() : (classify(n) === 'inline' && hasText(n)));
      if (loose) emitPara(seg, el, flexLike);
      else for (const n of seg) if (n.nodeType === 1) { if (classify(n) === 'atom') walk(n); else walkInline(n); }
      seg = [];
    };
    for (const k of Array.from(el.childNodes)) {
      if (k.nodeType === 3) { seg.push(k); continue; }
      if (k.nodeType !== 1 || k.tagName === 'X-PS') continue;
      const c = classify(k);
      if (c === 'none') continue;
      if (flexLike || c === 'block') { flush(); walk(k); continue; }
      seg.push(k);
    }
    flush();
  };
  const emitFinik = el => {
    const g = geoOf(el);
    items.push({t: 'finik', z: zOf(el), o: order++, x: g.x, y: g.y, w: g.w, h: g.h, rot: g.rot, op: opOf(el),
      mood: el.getAttribute('data-mood') || 'calm', day: el.getAttribute('data-day') || '25'});
  };
  const emitSvg = el => {
    const r = el.getBoundingClientRect();
    const clone = el.cloneNode(true);
    clone.setAttribute('width', String(r.width)); clone.setAttribute('height', String(r.height));
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.querySelectorAll('[class]').forEach(n => n.removeAttribute('class'));
    items.push({t: 'svg', z: zOf(el), o: order++, x: r.left - S.left, y: r.top - S.top, w: r.width, h: r.height, rot: 0, op: opOf(el), svg: clone.outerHTML});
  };
  const emitImg = (el, cs) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    items.push({t: 'img', z: zOf(el), o: order++, x: r.left - S.left, y: r.top - S.top, w: r.width, h: r.height, rot: 0,
      op: opOf(el), src: el.getAttribute('src') || '', rad: num(cs.borderTopLeftRadius)});
  };
  const walk = el => {
    const cs = gcs(el);
    if (cs.display === 'none') return;
    const cls = clsOf(el), tag = el.tagName.toLowerCase();
    if (el.classList.contains('sheen') || tag === 'x-ps' || tag === 'script' || tag === 'style') return;
    if (el.classList.contains('finik')) { emitFinik(el); return; }
    if (tag === 'svg') { emitSvg(el); return; }
    if (tag === 'img') { emitImg(el, cs); return; }
    if (cs.visibility === 'hidden') return;
    if (cs.display !== 'inline' && cs.display !== 'contents') pushBox(cs, geoOf(el), zOf(el), opOf(el), cls + ' ' + tag);
    pseudo(el, '::before');
    contentOf(el, cs);
    pseudo(el, '::after');
  };

  for (const k of Array.from(slide.children)) walk(k);
  meas.remove();
  hideCss.remove();
  const scs = gcs(slide);
  // текст слайда для сверки — без цифры дня на Финике (в PPTX Финик — картинка)
  const fk = Array.from(slide.querySelectorAll('.finik'));
  fk.forEach(f => { f.dataset.disp = f.style.display; f.style.display = 'none'; });
  const text = slide.innerText;
  fk.forEach(f => { f.style.display = f.dataset.disp || ''; delete f.dataset.disp; });
  return {cls: clsOf(slide), bg: {color: scs.backgroundColor, image: scs.backgroundImage}, items, styles, warns,
          text, section: slide.getAttribute('data-section') || ''};
}
"""


def _launch(p):
    return p.chromium.launch(channel="chrome", headless=True)


def extract_deck(name):
    """Возвращает список слайдов: фон, элементы, стили и текст (как в печати Chrome)."""
    from playwright.sync_api import sync_playwright
    url = (ROOT / "decks" / name / "index.html").resolve().as_uri()
    with sync_playwright() as p:
        b = _launch(p)
        pg = b.new_page(viewport={"width": SLIDE_W, "height": SLIDE_H}, device_scale_factor=1)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(url)
        pg.wait_for_timeout(800)
        pg.emulate_media(media="print")
        pg.evaluate("() => document.fonts.ready.then(() => true)")
        pg.wait_for_timeout(400)
        fonts = pg.evaluate("() => Array.from(document.fonts).filter(f => f.status === 'loaded').map(f => f.family + ' ' + f.weight)")
        n = pg.evaluate("() => document.querySelectorAll('.deck > section.slide').length")
        slides = [pg.evaluate(JS_EXTRACT, i) for i in range(n)]
        b.close()
    manrope = any("Manrope" in f for f in fonts)
    return {"slides": slides, "manrope": manrope, "errors": errors}


def render_pngs(svgs, finiks):
    """SVG-графики и Финик с цифрой дня, которой нет в assets/mascot/png/, — в PNG (прозрачный фон, ×2)."""
    from playwright.sync_api import sync_playwright
    out_svg, out_fk = {}, {}
    if not svgs and not finiks:
        return out_svg, out_fk
    finik_js = (ROOT / "decks" / "_shared" / "finik.js").read_text(encoding="utf-8")
    with sync_playwright() as p:
        b = _launch(p)
        for key, (svg, w, h) in svgs.items():
            pg = b.new_page(viewport={"width": max(1, math.ceil(w)), "height": max(1, math.ceil(h))}, device_scale_factor=2)
            pg.set_content(f"<html><body style='margin:0;background:transparent'>{svg}</body></html>")
            pg.wait_for_timeout(100)
            out_svg[key] = pg.screenshot(omit_background=True)
            pg.close()
        for mood, day in finiks:
            # тот же способ, что у assets/mascot/png/ (qa/tools/shoot.py svg): 400×440, ×2, без веб-шрифтов
            pg = b.new_page(viewport={"width": 400, "height": 440}, device_scale_factor=2)
            pg.set_content("<html><body style='margin:0;background:transparent'><div id='f' style='width:400px;height:440px'></div></body></html>")
            pg.add_script_tag(content=finik_js)
            pg.evaluate("([m, d]) => { const f = document.getElementById('f'); f.innerHTML = window.finikSVG(m, d);"
                        " const s = f.querySelector('svg'); s.setAttribute('width', '100%'); s.setAttribute('height', '100%'); }", [mood, day])
            pg.wait_for_timeout(150)
            out_fk[(mood, day)] = pg.screenshot(omit_background=True)
            pg.close()
        b.close()
    return out_svg, out_fk


def asset_finik_days():
    """Цифра дня в готовых PNG: из data-day соответствующего SVG (assets/mascot/finik-<mood>.svg)."""
    days = {}
    for mood in ("calm", "alert", "happy", "think"):
        svg = ROOT / "assets" / "mascot" / f"finik-{mood}.svg"
        png = ROOT / "assets" / "mascot" / "png" / f"finik-{mood}.png"
        if svg.exists() and png.exists():
            m = re.search(r'data-day="(\d+)"', svg.read_text(encoding="utf-8"))
            if m:
                days[mood] = m.group(1)
    return days


# ---------------------------------------------------------------------------------------------
# 2. Разбор CSS: цвета, градиенты, тени
# ---------------------------------------------------------------------------------------------
def split_top(s, sep=","):
    out, depth, cur = [], 0, []
    for ch in s:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == sep and depth == 0:
            out.append("".join(cur).strip())
            cur = []
        else:
            cur.append(ch)
    if "".join(cur).strip():
        out.append("".join(cur).strip())
    return out


def parse_color(s):
    """'rgb(1, 2, 3)' / 'rgba(1, 2, 3, .5)' → ((r, g, b), a)."""
    if not s:
        return None
    s = s.strip()
    if s == "transparent":
        return ((0, 0, 0), 0.0)
    m = re.match(r"rgba?\(([^)]*)\)", s)
    if not m:
        m2 = re.match(r"#([0-9a-fA-F]{6})", s)
        if m2:
            v = m2.group(1)
            return ((int(v[0:2], 16), int(v[2:4], 16), int(v[4:6], 16)), 1.0)
        return None
    parts = [p for p in re.split(r"[,\s/]+", m.group(1).strip()) if p]
    r, g, b = (float(parts[i]) for i in range(3))
    a = float(parts[3]) if len(parts) > 3 else 1.0
    return ((max(0, min(255, round(r))), max(0, min(255, round(g))), max(0, min(255, round(b)))), max(0.0, min(1.0, a)))


def over(top, bottom):
    """Наложение цветов (source-over): ((rgb), a) поверх ((rgb), a)."""
    (r1, g1, b1), a1 = top
    (r2, g2, b2), a2 = bottom
    a = a1 + a2 * (1 - a1)
    if a <= 1e-6:
        return ((0, 0, 0), 0.0)
    mix = lambda c1, c2: (c1 * a1 + c2 * a2 * (1 - a1)) / a
    return ((round(mix(r1, r2)), round(mix(g1, g2)), round(mix(b1, b2))), a)


DIRS = {"to top": 0, "to right": 90, "to bottom": 180, "to left": 270,
        "to top right": 45, "to right top": 45, "to bottom right": 135, "to right bottom": 135,
        "to bottom left": 225, "to left bottom": 225, "to top left": 315, "to left top": 315}


def parse_gradient(part):
    m = re.match(r"(repeating-)?(linear|radial|conic)-gradient\((.*)\)\s*$", part.strip(), re.S)
    if not m:
        return None
    rep, kind, body = m.groups()
    args = split_top(body)
    g = {"kind": kind, "rep": bool(rep), "angle": 180.0, "at": (50.0, 50.0), "stops": []}
    if args and not args[0].startswith(("rgb", "#", "transparent")):
        head = args.pop(0)
        if kind == "linear":
            md = re.match(r"(-?[\d.]+)(deg|turn|rad|grad)", head)
            if md:
                v, u = float(md.group(1)), md.group(2)
                g["angle"] = v * {"deg": 1, "turn": 360, "rad": 180 / math.pi, "grad": 0.9}[u]
            elif head in DIRS:
                g["angle"] = DIRS[head]
        else:
            ma = re.search(r"at\s+(-?[\d.]+)%\s+(-?[\d.]+)%", head)
            if ma:
                g["at"] = (float(ma.group(1)), float(ma.group(2)))
            mf = re.search(r"from\s+(-?[\d.]+)deg", head)
            if mf:
                g["angle"] = float(mf.group(1))
            ms = re.match(r"([\d.]+)px", head)
            if ms:
                g["size"] = float(ms.group(1))
    for a in args:
        mc = re.match(r"(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}|transparent)\s*(.*)$", a.strip())
        if not mc:
            continue
        col = parse_color(mc.group(1))
        poss = mc.group(2).split()
        if not poss:
            g["stops"].append([None, col])
        for ptxt in poss:
            mp = re.match(r"(-?[\d.]+)(%|px|deg)?", ptxt)
            if not mp:
                continue
            v, u = float(mp.group(1)), mp.group(2) or "%"
            g["stops"].append([(v, u), col])
    return g


def norm_stops(g, length):
    """Позиции стопов → доли 0…1 (правила CSS для пропущенных позиций)."""
    st = g["stops"]
    if not st:
        return []
    pos = []
    for p, _ in st:
        if p is None:
            pos.append(None)
        else:
            v, u = p
            pos.append(v / 100 if u == "%" else (v / 360 if u == "deg" else (v / length if length else 0)))
    if pos[0] is None:
        pos[0] = 0.0
    if pos[-1] is None:
        pos[-1] = 1.0
    for i in range(1, len(pos)):           # монотонность
        if pos[i] is not None:
            pos[i] = max(pos[i], max(p for p in pos[:i] if p is not None))
    i = 0
    while i < len(pos):
        if pos[i] is None:
            j = i
            while pos[j] is None:
                j += 1
            a, b = pos[i - 1], pos[j]
            for k in range(i, j):
                pos[k] = a + (b - a) * (k - i + 1) / (j - i + 1)
            i = j
        i += 1
    return [[max(0.0, min(1.0, p)), c] for p, (_, c) in zip(pos, st)]


def avg_color(stops):
    if not stops:
        return ((0, 0, 0), 0.0)
    a = sum(c[1] for _, c in stops) / len(stops)
    if a <= 1e-6:
        return (stops[0][1][0], 0.0)
    rgb = tuple(round(sum(c[0][k] * c[1] for _, c in stops) / (a * len(stops))) for k in range(3))
    return (rgb, a)


def fill_spec(bg, img, w, h):
    """CSS-фон → ('solid', ((rgb), a)) | ('grad', {...}) | ('dash', ((rgb), a)) | None."""
    base = parse_color(bg) if bg else None
    layers = []
    if img and img != "none":
        for part in split_top(img):
            g = parse_gradient(part)
            if g:
                layers.append(g)
    if not layers:
        return ("solid", base) if base and base[1] > 0.003 else None
    top = layers[0]
    length = abs(w * math.sin(math.radians(top["angle"]))) + abs(h * math.cos(math.radians(top["angle"])))
    if top["kind"] == "conic":
        # половинная «диаграмма» (отметка «частично»): резкая граница линейного градиента
        stops = norm_stops(top, 1)
        c1 = stops[0][1] if stops else ((127, 227, 255), 1.0)
        c2 = stops[-1][1] if stops else ((255, 255, 255), 0.12)
        top = {"kind": "linear", "rep": False, "angle": (top["angle"] + 270) % 360, "at": (50, 50), "stops": []}
        stops = [[0.0, c1], [0.5, c1], [0.5, c2], [1.0, c2]]
    else:
        stops = norm_stops(top, length or max(w, h))
    under = base if base else ((0, 0, 0), 0.0)
    for lay in reversed(layers[1:]):
        under = over(avg_color(norm_stops(lay, max(w, h))), under)
    if top.get("rep"):
        col = next((c for _, c in stops if c[1] > 0.05), stops[0][1])
        return ("dash", over(col, under) if under[1] > 0 else col)
    if under[1] > 0:
        stops = [[p, over(c, under)] for p, c in stops]
    if len({(c[0], round(c[1], 3)) for _, c in stops}) == 1:
        return ("solid", stops[0][1])
    return ("grad", {"kind": top["kind"], "angle": top["angle"], "at": top["at"], "stops": stops})


def parse_shadows(s):
    out = []
    if not s or s == "none":
        return out
    for part in split_top(s):
        inset = "inset" in part
        mc = re.search(r"rgba?\([^)]*\)", part)
        col = parse_color(mc.group(0)) if mc else ((0, 0, 0), 1.0)
        rest = (part[:mc.start()] + part[mc.end():]) if mc else part
        nums = [float(v) for v in re.findall(r"(-?[\d.]+)px", rest)]
        while len(nums) < 4:
            nums.append(0.0)
        dx, dy, blur, spread = nums[:4]
        out.append({"inset": inset, "color": col, "dx": dx, "dy": dy, "blur": blur, "spread": spread})
    return out


# ---------------------------------------------------------------------------------------------
# 3. Сборка PPTX
# ---------------------------------------------------------------------------------------------
def E(px):
    return Emu(int(round(px * EMU_PX)))


def hexrgb(rgb):
    return "%02X%02X%02X" % tuple(rgb)


def clr_xml(col, op=1.0):
    rgb, a = col
    a = max(0.0, min(1.0, a * op))
    alpha = "" if a >= 0.999 else f'<a:alpha val="{int(round(a * 100000))}"/>'
    return f'<a:srgbClr val="{hexrgb(rgb)}">{alpha}</a:srgbClr>'


def fill_xml(spec, op=1.0):
    kind, v = spec
    if kind in ("solid", "dash"):
        return f"<a:solidFill>{clr_xml(v, op)}</a:solidFill>"
    stops = v["stops"]
    gs = "".join(f'<a:gs pos="{int(round(p * 100000))}">{clr_xml(c, op)}</a:gs>' for p, c in stops)
    if v["kind"] == "linear":
        shade = f'<a:lin ang="{int(round(((v["angle"] - 90) % 360) * 60000))}" scaled="0"/>'
    else:
        l, t = v["at"]
        l, t = max(0, min(100, l)), max(0, min(100, t))
        shade = (f'<a:path path="circle"><a:fillToRect l="{int(l * 1000)}" t="{int(t * 1000)}" '
                 f'r="{int((100 - l) * 1000)}" b="{int((100 - t) * 1000)}"/></a:path>')
    return f'<a:gradFill rotWithShape="1"><a:gsLst>{gs}</a:gsLst>{shade}</a:gradFill>'


def X(xml):
    return etree.fromstring(f'<root xmlns:a="{A_NS}" xmlns:p="{P_NS}">{xml}</root>')[0]


def set_sppr(shape, fill=None, line=None, effects=None):
    """Заменяет заливку, контур и эффекты в spPr (порядок элементов — по схеме)."""
    spPr = shape._element.spPr
    for tag in ("a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill", "a:ln", "a:effectLst"):
        for el in spPr.findall(qn(tag)):
            spPr.remove(el)
    geom = spPr.find(qn("a:prstGeom"))
    if geom is None:
        geom = spPr.find(qn("a:custGeom"))
    idx = list(spPr).index(geom) + 1 if geom is not None else len(spPr)
    new = [X(fill) if fill else X("<a:noFill/>"), X(line) if line else X("<a:ln><a:noFill/></a:ln>")]
    if effects:
        new.append(X(f"<a:effectLst>{effects}</a:effectLst>"))
    for k, el in enumerate(new):
        spPr.insert(idx + k, el)
    st = shape._element.find(qn("p:style"))
    if st is not None:
        shape._element.remove(st)


def line_xml(width_px, col, op=1.0, dash=None, cap=None):
    w = max(1, int(round(width_px * EMU_PX)))
    capa = f' cap="{cap}"' if cap else ""
    d = f'<a:prstDash val="{dash}"/>' if dash else ""
    return f'<a:ln w="{w}"{capa}><a:solidFill>{clr_xml(col, op)}</a:solidFill>{d}</a:ln>'


def effects_xml(shadows, op, is_orb_blur=0):
    parts = []
    if is_orb_blur:
        parts.append(f'<a:softEdge rad="{int(is_orb_blur * EMU_PX * 1.5)}"/>')
        return "".join(parts)
    outer = [s for s in shadows if not s["inset"] and s["blur"] > 0]
    glow = next((s for s in outer if abs(s["dx"]) < 0.5 and abs(s["dy"]) < 0.5 and s["color"][1] >= 0.2), None)
    drop = next((s for s in outer if abs(s["dx"]) >= 0.5 or abs(s["dy"]) >= 0.5), None)
    if glow is not None:
        rgb, a = glow["color"]
        parts.append(f'<a:glow rad="{int(glow["blur"] * 0.5 * EMU_PX)}">{clr_xml((rgb, a * 0.6), op)}</a:glow>')
    if drop is not None:
        dist = math.hypot(drop["dx"], drop["dy"])
        ang = (math.degrees(math.atan2(drop["dy"], drop["dx"])) % 360)
        parts.append(f'<a:outerShdw blurRad="{int(drop["blur"] * EMU_PX)}" dist="{int(dist * EMU_PX)}" dir="{int(ang * 60000)}" '
                     f'algn="ctr" rotWithShape="0">{clr_xml(drop["color"], op)}</a:outerShdw>')
    # порядок в effectLst: … glow, innerShdw, outerShdw … softEdge
    return "".join(parts)


DASH = {"dashed": "dash", "dotted": "sysDot"}


def fill_alpha(spec, op=1.0):
    """Наименьшая непрозрачность заливки (0 — нет заливки)."""
    if not spec:
        return 0.0
    kind, v = spec
    if kind in ("solid", "dash"):
        return v[1] * op
    return min(c[1] for _, c in v["stops"]) * op


def add_box(slide, it, stats):
    x, y, w, h, rot, op = it["x"], it["y"], it["w"], it["h"], it.get("rot", 0), it.get("op", 1.0)
    spec = fill_spec(it.get("bg"), it.get("img"), w, h)
    bw, bc, bs = it["bw"], it["bc"], it["bs"]
    cols = [parse_color(c) for c in bc]
    sides = [(bw[i], cols[i], bs[i]) for i in range(4) if bw[i] > 0 and cols[i] and cols[i][1] > 0.003]
    uniform = len(sides) == 4 and len({(round(s[0], 2), s[1][0], round(s[1][1], 3), s[2]) for s in sides}) == 1
    shadows = parse_shadows(it.get("shadow"))
    # «кольцо» box-shadow без размытия (0 0 0 6px …) — отдельная фигура позади
    for s in shadows:
        if not s["inset"] and s["blur"] == 0 and s["spread"] > 0 and s["color"][1] > 0.003:
            sp = s["spread"]
            ring = dict(it, x=x - sp + s["dx"], y=y - sp + s["dy"], w=w + 2 * sp, h=h + 2 * sp, bg=None, img=None,
                        bw=[0, 0, 0, 0], bc=it["bc"], bs=it["bs"], shadow=None,
                        rad=[r + sp if r > 0 else 0 for r in it["rad"]])
            _shape(slide, ring, ("solid", s["color"]), None, None, stats)
    if spec and spec[0] == "dash" and h <= 8:          # повторяющийся градиент на тонкой полосе — пунктир
        yy = y + h / 2
        _connector(slide, x, yy, x + w, yy, h, spec[1], op, "dash", stats, rot=rot, cx=x + w / 2, cy=y + h / 2)
        return
    line = None
    if uniform:
        wpx, col, style = sides[0]
        line = line_xml(wpx, col, op, DASH.get(style))
    # PowerPoint рисует тень и под полупрозрачной фигурой — сквозь стекло она темнила бы карточку,
    # поэтому тени и свечение — только у почти непрозрачных фигур (кнопки, кружки, точки шкалы)
    eff = effects_xml(shadows, op, it.get("blur", 0)) if (it.get("blur") or fill_alpha(spec, op) >= 0.6) else None
    if spec or line:
        _shape(slide, it, spec, line, eff, stats)
    if sides and not uniform:                           # отдельные стороны рамки — линиями (с поворотом)
        cx, cy = x + w / 2, y + h / 2
        for i, (wpx, col, style) in enumerate([(bw[k], cols[k], bs[k]) for k in range(4)]):
            if not (wpx > 0 and col and col[1] > 0.003):
                continue
            half = wpx / 2
            seg = {0: (x, y + half, x + w, y + half), 1: (x + w - half, y, x + w - half, y + h),
                   2: (x, y + h - half, x + w, y + h - half), 3: (x + half, y, x + half, y + h)}[i]
            _connector(slide, *seg, wpx, col, op, DASH.get(style), stats, rot=rot, cx=cx, cy=cy)


def _rotp(px_, py_, cx, cy, deg):
    if not deg:
        return px_, py_
    a = math.radians(deg)
    dx, dy = px_ - cx, py_ - cy
    return cx + dx * math.cos(a) - dy * math.sin(a), cy + dx * math.sin(a) + dy * math.cos(a)


def _connector(slide, x1, y1, x2, y2, wpx, col, op, dash, stats, rot=0, cx=0, cy=0):
    x1, y1 = _rotp(x1, y1, cx, cy, rot)
    x2, y2 = _rotp(x2, y2, cx, cy, rot)
    c = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, E(x1), E(y1), E(x2), E(y2))
    spPr = c._element.spPr
    for el in spPr.findall(qn("a:ln")):
        spPr.remove(el)
    spPr.append(X(line_xml(wpx, col, op, dash, cap="rnd" if not dash else None)))
    st = c._element.find(qn("p:style"))
    if st is not None:
        c._element.remove(st)
    stats["lines"] += 1


def _shape(slide, it, spec, line, eff, stats):
    x, y, w, h, op = it["x"], it["y"], it["w"], it["h"], it.get("op", 1.0)
    rad = it.get("rad") or [0, 0, 0, 0]
    mn = max(0.5, min(w, h))
    if it.get("ell") and abs(w - h) < 2:
        shp = slide.shapes.add_shape(MSO_SHAPE.OVAL, E(x), E(y), E(w), E(h))
    elif max(rad) < 0.5:
        shp = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, E(x), E(y), E(w), E(h))
    elif max(rad) - min(rad) < 0.5:
        shp = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, E(x), E(y), E(w), E(h))
        shp.adjustments[0] = min(0.5, rad[0] / mn)
    else:                                               # разные радиусы сверху и снизу
        shp = slide.shapes.add_shape(MSO_SHAPE.ROUND_2_SAME_RECTANGLE, E(x), E(y), E(w), E(h))
        shp.adjustments[0] = min(0.5, max(rad[0], rad[1]) / mn)
        shp.adjustments[1] = min(0.5, max(rad[2], rad[3]) / mn)
    if it.get("rot"):
        shp.rotation = it["rot"]
    set_sppr(shp, fill_xml(spec, op) if spec else None, line, eff)
    tb = shp._element.find(qn("p:txBody"))
    if tb is not None:
        shp._element.remove(tb)
    stats["shapes"] += 1
    return shp


def set_background(slide, bg):
    spec = fill_spec(bg.get("color"), bg.get("image"), SLIDE_W, SLIDE_H) or ("solid", ((6, 21, 77), 1.0))
    cSld = slide._element.find(qn("p:cSld"))
    for old in cSld.findall(qn("p:bg")):
        cSld.remove(old)
    cSld.insert(0, X(f"<p:bg><p:bgPr>{fill_xml(spec)}<a:effectLst/></p:bgPr></p:bg>"))


def style_run(run, st, text, adj=0.0):
    f = run.font
    f.name = FONT
    f.size = Pt(st["size"] * 0.5)
    f.bold = st["weight"] >= 700
    f.italic = bool(st.get("italic"))
    if st.get("ul"):
        f.underline = True
    rPr = run._r.get_or_add_rPr()
    rPr.set("lang", "ru-RU")              # иначе PowerPoint проверяет русский текст как английский
    latin = rPr.find(qn("a:latin"))
    for k, v in FONT_ATTRS.items():
        latin.set(k, v)
    spc = int(round(((st.get("ls") or 0) + adj) * 0.5 * 100))     # px → pt × 100
    if spc:
        rPr.set("spc", str(spc))
    col = parse_color(st["color"]) or ((255, 255, 255), 1.0)
    op = st.get("op", 1.0)
    grad = None
    if st.get("grad"):
        g = fill_spec(None, st["grad"], 400, 100)
        if g and g[0] == "grad":
            grad = g
    if grad:
        fill = X(fill_xml(grad, op))
    else:
        fill = X(f"<a:solidFill>{clr_xml(col, op)}</a:solidFill>")
    for old in rPr.findall(qn("a:solidFill")) + rPr.findall(qn("a:gradFill")):
        rPr.remove(old)
    ln = rPr.find(qn("a:ln"))
    rPr.insert(1 if ln is not None else 0, fill)
    if st.get("href"):
        run.hyperlink.address = st["href"]


def add_text(slide, it, styles, stats):
    lines = it["lines"]
    n = len(lines)
    gx, gr = it["gx"], it["gr"]
    width = max(4.0, gr - gx)
    slack = max(8.0, width * 0.04)
    if n > 1:
        centers = [(L["t"] + L["b"]) / 2 for L in lines]
        pitch = (centers[-1] - centers[0]) / (n - 1)
    else:
        pitch = lines[0]["lh"] or (lines[0]["b"] - lines[0]["t"])
    pitch = max(pitch, 1.0)
    top = (lines[0]["t"] + lines[0]["b"]) / 2 - pitch / 2
    height = pitch * n
    align = it["align"]
    if it.get("box"):
        bx = it["box"]
        x, w, top, height = bx["x"], bx["w"], bx["y"], bx["h"]
    elif align == "l":
        x, w = gx, width + slack
    elif align == "r":
        x, w = gr - width - slack, width + slack
    else:
        x, w = (gx + gr) / 2 - (width + slack) / 2, width + slack
    bullet = it.get("bullet")
    if bullet:
        x -= bullet["indent"]
        w += bullet["indent"]
    tb = slide.shapes.add_textbox(E(x), E(top), E(w), E(height))
    tf = tb.text_frame
    tf.word_wrap = False
    tf.auto_size = MSO_AUTO_SIZE.NONE
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    tf.vertical_anchor = MSO_ANCHOR.TOP if n > 1 else MSO_ANCHOR.MIDDLE
    p = tf.paragraphs[0]
    p.alignment = {"l": PP_ALIGN.LEFT, "c": PP_ALIGN.CENTER, "r": PP_ALIGN.RIGHT}[align]
    if n > 1:
        p.line_spacing = Pt(pitch * 0.5)
    if bullet:
        pPr = p._p.get_or_add_pPr()
        ind = int(round(bullet["indent"] * EMU_PX))
        pPr.set("marL", str(ind))
        pPr.set("indent", str(-ind))
        bc = parse_color(bullet["color"]) or ((255, 255, 255), 1.0)
        for xml in (f"<a:buClr>{clr_xml(bc)}</a:buClr>", '<a:buSzPct val="100000"/>',
                    '<a:buFont typeface="Arial" panose="020B0604020202020204" pitchFamily="34" charset="0"/>',
                    f'<a:buChar char="{bullet["char"]}"/>'):
            pPr.append(X(xml))
    texts = []
    last_st = None
    for li, L in enumerate(lines):
        if li:
            br = etree.SubElement(p._p, qn("a:br"))
            if last_st is not None:
                rp = etree.SubElement(br, qn("a:rPr"))
                rp.set("lang", "ru-RU")
                rp.set("sz", str(int(round(last_st["size"] * 0.5 * 100))))
        for text, sid in L["runs"]:
            st = styles[sid]
            text = text.translate(STRIP_CHARS)
            if st.get("upper"):
                text = text.upper()
            if not text:
                continue
            r = p.add_run()
            r.text = text
            style_run(r, st, text, L.get("adj") or 0.0)
            last_st = st
            texts.append(text)
            stats["squeezed"] += 1 if L.get("adj") else 0
    stats["texts"] += 1
    return " ".join(texts)


def add_picture(slide, it, blob, stats):
    pic = slide.shapes.add_picture(io.BytesIO(blob), E(it["x"]), E(it["y"]), E(it["w"]), E(it["h"]))
    if it.get("rot"):
        pic.rotation = it["rot"]
    stats["pictures"] += 1
    return pic


def patch_theme_fonts(prs):
    part = prs.slide_master.part.part_related_by(RT.THEME)
    xml = part.blob.decode("utf-8")
    attrs = " ".join(f'{k}="{v}"' for k, v in FONT_ATTRS.items())
    xml = re.sub(r'(<a:(?:major|minor)Font>\s*)<a:latin [^>]*/>', rf'\1<a:latin typeface="{FONT}" {attrs}/>', xml)
    part._blob = xml.encode("utf-8")


def expected_slides(name):
    """Число слайдов по факту — <section class="slide …"> в decks/<name>/index.html."""
    html_text = (ROOT / "decks" / name / "index.html").read_text(encoding="utf-8")
    return len(re.findall(r'<section\s+class="slide[\s"]', html_text))


def deck_title(name):
    html_text = (ROOT / "decks" / name / "index.html").read_text(encoding="utf-8")
    m = re.search(r"<title>(.*?)</title>", html_text, re.S)
    return html.unescape(m.group(1).strip()) if m else f"Финкалендарь — {name}"


def set_core_properties(prs, title):
    """Метаданные PPTX: автор и последний изменивший — команда, без служебных значений python-pptx."""
    import datetime as _dt
    now = _dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None, microsecond=0)
    cp = prs.core_properties
    cp.title = title
    cp.author = AUTHOR
    cp.last_modified_by = AUTHOR
    cp.subject = "Конкурс «Финтех без границ», трек «Решения для розничных клиентов»"
    cp.keywords = "Финкалендарь; MVP v3; ноябрь 2026"
    cp.category = "Презентация"
    cp.comments = "Финкалендарь — календарь денежных событий клиента в приложении банка. " + AUTHOR
    cp.content_status = "MVP v3, ноябрь 2026"
    cp.language = "ru-RU"
    cp.identifier = "fincalendar-" + re.sub(r"\W+", "-", title.lower())[:40].strip("-")
    cp.version = "MVP v3"
    cp.revision = 1
    cp.created = now
    cp.modified = now
    cp.last_printed = now


def parse_notes(path):
    """decks/<name>/notes.md: «## 3. …» или «## Слайд 3. …» → {3: текст}."""
    notes, cur, buf = {}, None, []
    for line in path.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^##\s+(?:Слайд\s+)?(\d+)\.\s*(.*)$", line)
        if m:
            if cur is not None:
                notes[cur] = buf
            cur, buf = int(m.group(1)), []
            continue
        if line.startswith("# "):
            # заголовок первого уровня завершает заметки текущего слайда
            if cur is not None:
                notes[cur] = buf
            cur, buf = None, []
            continue
        if cur is not None:
            buf.append(line)
    if cur is not None:
        notes[cur] = buf
    out = {}
    for k, lines in notes.items():
        text = "\n".join(lines).strip()
        text = re.sub(r"`([^`]*)`", r"\1", text)
        text = re.sub(r"\*\*([^*]+)\*\*", r"\1", text)
        text = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"\1", text)
        text = re.sub(r"\n{2,}", "\n", text)
        text = html.unescape(text)  # &nbsp; и другие сущности из Markdown → символы
        out[k] = text
    return out


def build(name, log):
    data = extract_deck(name)
    slides = data["slides"]
    notes_path = ROOT / "decks" / name / "notes.md"
    notes = parse_notes(notes_path) if notes_path.exists() else {}
    days = asset_finik_days()
    svgs, need_fk = {}, set()
    for si, s in enumerate(slides):
        for k, it in enumerate(s["items"]):
            if it["t"] == "svg":
                svgs[(si, k)] = (it["svg"], it["w"], it["h"])
            elif it["t"] == "finik" and days.get(it["mood"]) != str(it["day"]):
                need_fk.add((it["mood"], str(it["day"])))
    svg_png, fk_png = render_pngs(svgs, sorted(need_fk))

    prs = Presentation()
    prs.slide_width, prs.slide_height = Emu(SLIDE_W * EMU_PX), Emu(SLIDE_H * EMU_PX)
    set_core_properties(prs, deck_title(name))
    patch_theme_fonts(prs)
    layout = prs.slide_layouts[6]
    report = {"deck": name, "manrope_in_chrome": data["manrope"], "page_errors": data["errors"], "slides": []}
    for si, s in enumerate(slides):
        sl = prs.slides.add_slide(layout)
        for ph in list(sl.placeholders):
            ph._element.getparent().remove(ph._element)
        set_background(sl, s["bg"])
        stats = {"shapes": 0, "lines": 0, "texts": 0, "pictures": 0, "squeezed": 0, "finik": []}
        order = sorted(range(len(s["items"])), key=lambda k: (s["items"][k]["z"], s["items"][k]["o"]))
        for k in order:
            it = s["items"][k]
            if it["t"] == "box":
                add_box(sl, it, stats)
            elif it["t"] == "text":
                add_text(sl, it, s["styles"], stats)
            elif it["t"] == "svg":
                add_picture(sl, it, svg_png[(si, k)], stats)
            elif it["t"] == "img":
                src = (ROOT / "decks" / name / it["src"]).resolve()
                pic = add_picture(sl, it, src.read_bytes(), stats)
                pic.name = "Экран " + src.stem
                if it.get("rad"):
                    pic.auto_shape_type = MSO_SHAPE.ROUNDED_RECTANGLE
                    geom = pic._element.spPr.find(qn("a:prstGeom"))
                    av = geom.find(qn("a:avLst"))
                    if av is None:
                        av = etree.SubElement(geom, qn("a:avLst"))
                    gd = etree.SubElement(av, qn("a:gd"))
                    gd.set("name", "adj")
                    gd.set("fmla", f"val {int(min(0.5, it['rad'] / max(1.0, min(it['w'], it['h']))) * 100000)}")
            elif it["t"] == "finik":
                day = str(it["day"])
                if days.get(it["mood"]) == day:
                    blob = (ROOT / "assets" / "mascot" / "png" / f"finik-{it['mood']}.png").read_bytes()
                    src = f"assets/mascot/png/finik-{it['mood']}.png"
                else:
                    blob = fk_png[(it["mood"], day)]
                    src = f"decks/_shared/finik.js ({it['mood']}, {day})"
                pic = add_picture(sl, it, blob, stats)
                pic.name = f"Финик {it['mood']} {day}"
                stats["finik"].append(src)
        text = notes.get(si + 1, "")
        if text:
            ntf = sl.notes_slide.notes_text_frame
            ntf.text = text
            for para in ntf.paragraphs:
                for r in para.runs:
                    r._r.get_or_add_rPr().set("lang", "ru-RU")
        report["slides"].append({"n": si + 1, "section": s["section"], **stats, "warns": s["warns"]})
    out = ROOT / "decks" / name / "deck.pptx"
    prs.save(out)
    report["file"] = str(out.relative_to(ROOT)).replace("\\", "/")
    report["size_mb"] = round(out.stat().st_size / 1e6, 2)
    log.append(report)
    return data


# ---------------------------------------------------------------------------------------------
# 4. Проверки
# ---------------------------------------------------------------------------------------------
WORD = re.compile(r"[0-9A-Za-zА-Яа-яЁё]+(?:[.,][0-9]+)*")


def tokens(text):
    text = text.translate(STRIP_CHARS).replace("\u00a0", " ")
    return WORD.findall(text)


def check_pptx(name, html_slides=None):
    from collections import Counter
    path = ROOT / "decks" / name / "deck.pptx"
    res = {"file": str(path.relative_to(ROOT)).replace("\\", "/"), "ok": True, "problems": []}
    if not path.exists():
        res.update(ok=False, problems=["нет файла"])
        return res
    prs = Presentation(path)
    res["slides"] = len(prs.slides)
    res["size_mb"] = round(path.stat().st_size / 1e6, 2)
    res["inches"] = (round(prs.slide_width / 914400, 3), round(prs.slide_height / 914400, 3))
    want_n = expected_slides(name)
    res["expected_slides"] = want_n
    if len(prs.slides) != want_n:
        res["problems"].append(f"слайдов {len(prs.slides)}, ожидалось {want_n}")
    has_notes_file = (ROOT / "decks" / name / "notes.md").exists()
    res["notes_file"] = has_notes_file
    cp = prs.core_properties
    res["core"] = {"title": cp.title, "author": cp.author, "last_modified_by": cp.last_modified_by}
    for fld in ("title", "author", "last_modified_by", "subject", "keywords", "category", "comments"):
        v = getattr(cp, fld) or ""
        if not v.strip() or "python-pptx" in v.lower():
            res["problems"].append(f"метаданные PPTX: поле {fld} пустое или служебное")
    per = []
    for i, sl in enumerate(prs.slides, 1):
        txt = []
        pics = 0
        for sh in sl.shapes:
            if sh.has_text_frame and sh.text_frame.text.strip():
                txt.append(sh.text_frame.text)
            if sh.shape_type == 13:  # PICTURE
                pics += 1
                if not sh.image.blob or len(sh.image.blob) < 100:
                    res["problems"].append(f"слайд {i}: пустая картинка {sh.name}")
        notes = sl.has_notes_slide and sl.notes_slide.notes_text_frame.text.strip()
        if not notes and has_notes_file:
            res["problems"].append(f"слайд {i}: нет заметок")
        if not txt:
            res["problems"].append(f"слайд {i}: нет текста")
        row = {"n": i, "shapes": len(sl.shapes), "text_boxes": len(txt), "pictures": pics,
               "notes_chars": len(notes or ""), "finik": [sh.name for sh in sl.shapes if sh.name.startswith("Финик")]}
        if html_slides:
            want = Counter(tokens(html_slides[i - 1]["text"]))
            seq = tokens(" ".join(txt))
            have = Counter(seq)
            # innerText склеивает слово и плашку без пробела («подключившихгипотеза») — это два слова подряд
            pairs = Counter(a + b for a, b in zip(seq, seq[1:]))
            missing = {w: c - have[w] - pairs[w] for w, c in want.items() if have[w] + pairs[w] < c}
            row["html_words"] = sum(want.values())
            row["missing_words"] = missing
            if missing:
                res["problems"].append(f"слайд {i}: нет слов из HTML: {missing}")
            fk_html = sum(1 for it in html_slides[i - 1]["items"] if it["t"] == "finik")
            if fk_html != len(row["finik"]):
                res["problems"].append(f"слайд {i}: Финик в HTML — {fk_html}, в PPTX — {len(row['finik'])}")
        per.append(row)
    res["per_slide"] = per
    xmlp = xml_order_problems(path)
    res["xml_order_ok"] = not xmlp
    res["problems"] += xmlp
    res["ok"] = not res["problems"]
    return res


# порядок дочерних элементов по ECMA-376 (элементы одной группы — один ранг)
_FILL = ("noFill", "solidFill", "gradFill", "blipFill", "pattFill", "grpFill")
XML_ORDER = {
    "spPr": [("xfrm",), ("custGeom", "prstGeom"), _FILL, ("ln",), ("effectLst", "effectDag"), ("scene3d",), ("sp3d",), ("extLst",)],
    "rPr": [("ln",), _FILL, ("effectLst", "effectDag"), ("highlight",), ("uLnTx", "uLn"), ("uFillTx", "uFill"),
            ("latin",), ("ea",), ("cs",), ("sym",), ("hlinkClick",), ("hlinkMouseOver",), ("rtl",), ("extLst",)],
    "pPr": [("lnSpc",), ("spcBef",), ("spcAft",), ("buClrTx", "buClr"), ("buSzTx", "buSzPct", "buSzPts"), ("buFontTx", "buFont"),
            ("buNone", "buAutoNum", "buChar", "buBlip"), ("tabLst",), ("defRPr",), ("extLst",)],
    "effectLst": [("blur",), ("fillOverlay",), ("glow",), ("innerShdw",), ("outerShdw",), ("prstShdw",), ("reflection",), ("softEdge",)],
    "ln": [_FILL, ("prstDash", "custDash"), ("round", "bevel", "miter"), ("headEnd",), ("tailEnd",), ("extLst",)],
    "bodyPr": [("prstTxWarp",), ("noAutofit", "normAutofit", "spAutoFit"), ("scene3d",), ("sp3d",), ("flatTx",), ("extLst",)],
    "sp": [("nvSpPr",), ("spPr",), ("style",), ("txBody",), ("extLst",)],
    "txBody": [("bodyPr",), ("lstStyle",), ("p",)],
    "p": [("pPr",), ("r", "br", "fld"), ("endParaRPr",)],
    "cSld": [("bg",), ("spTree",), ("custDataLst",), ("controls",), ("extLst",)],
    "bgPr": [_FILL, ("effectLst", "effectDag"), ("extLst",)],
    "gradFill": [("gsLst",), ("lin", "path"), ("tileRect",)],
}


def xml_order_problems(path):
    import zipfile
    probs = []
    with zipfile.ZipFile(path) as z:
        for name in sorted(n for n in z.namelist() if re.match(r"ppt/(slides|notesSlides)/[^/]+\.xml$", n)):
            root = etree.fromstring(z.read(name))
            for el in root.iter():
                if not isinstance(el.tag, str):
                    continue
                rule = XML_ORDER.get(etree.QName(el).localname)
                if not rule:
                    continue
                last = -1
                for ch in el:
                    if not isinstance(ch.tag, str):
                        continue
                    ln = etree.QName(ch).localname
                    rank = next((i for i, grp in enumerate(rule) if ln in grp), None)
                    if rank is None or rank < last:
                        probs.append(f"{name}: <{etree.QName(el).localname}> → <{ln}> не на своём месте")
                        break
                    last = rank
                if len(probs) > 20:
                    return probs
    return probs


def html_finik_count(slides):
    return [sum(1 for it in s["items"] if it["t"] == "finik") for s in slides]


# ---------------------------------------------------------------------------------------------
# 5. PDF: печать Chrome через qa/tools/shoot.py, сжатие без потерь (PyMuPDF)
# ---------------------------------------------------------------------------------------------
def build_pdf(name, log):
    pdf = ROOT / "decks" / name / "deck.pdf"
    cmd = [sys.executable, "-X", "utf8", str(ROOT / "qa" / "tools" / "shoot.py"), "deck", f"decks/{name}/index.html",
           "--name", name, "--pdf", f"decks/{name}/deck.pdf"]
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, encoding="utf-8")
    info = {"deck": name, "shoot_exit": r.returncode}
    try:
        rep = json.loads(r.stdout)
        info["shoot_problems"] = {k: v for k, v in rep.get("slides", {}).items() if any(d["problems"] for d in v.values())}
        info["console"], info["external"] = rep.get("console", []), rep.get("external", [])
    except Exception:
        info["shoot_stdout_tail"] = r.stdout[-400:] + r.stderr[-400:]
    info["raw_mb"] = round(pdf.stat().st_size / 1e6, 2) if pdf.exists() else None
    try:
        import pymupdf
        doc = pymupdf.open(pdf)
        title = deck_title(name)
        doc.set_metadata({"title": title, "author": AUTHOR, "subject": title, "creator": AUTHOR,
                          "producer": AUTHOR, "keywords": "Финкалендарь; MVP v3; ноябрь 2026",
                          "creationDate": pymupdf.get_pdf_now(), "modDate": pymupdf.get_pdf_now()})
        tmp = pdf.with_suffix(".tmp.pdf")
        doc.save(tmp, garbage=4, deflate=True, deflate_images=True, deflate_fonts=True, use_objstms=1)
        doc.close()
        os.replace(tmp, pdf)
    except ImportError:
        info["optimize"] = "PyMuPDF нет — PDF без сжатия"
    info.update(check_pdf(name))
    log.append(info)


def check_pdf(name):
    pdf = ROOT / "decks" / name / "deck.pdf"
    if not pdf.exists():
        return {"pdf_ok": False}
    try:
        import pymupdf
    except ImportError:
        return {"pdf_mb": round(pdf.stat().st_size / 1e6, 2)}
    doc = pymupdf.open(pdf)
    sizes = {(round(p.rect.width / 0.75), round(p.rect.height / 0.75)) for p in doc}
    res = {"pdf_pages": doc.page_count, "pdf_page_px": sorted(sizes), "pdf_mb": round(pdf.stat().st_size / 1e6, 2),
           "pdf_text_pages": sum(1 for p in doc if p.get_text().strip())}
    want_n = expected_slides(name)
    links = [l.get("uri") or l.get("file") or "" for pg in doc for l in pg.get_links()]
    local = sorted({m.group(0) for pg in doc for m in LOCAL_PATH.finditer(pg.get_text())})
    local += [u for u in links if u.startswith("file:") or LOCAL_PATH.search(u)]
    meta = doc.metadata or {}
    res["pdf_local_paths"] = local
    res["pdf_meta"] = {"title": meta.get("title"), "author": meta.get("author")}
    res["pdf_ok"] = (doc.page_count == want_n and sizes == {(1920, 1080)} and res["pdf_text_pages"] == want_n
                     and not local and meta.get("author") == AUTHOR and bool(meta.get("title")))
    res["pdf_over_15mb"] = res["pdf_mb"] > 15
    doc.close()
    return res


# ---------------------------------------------------------------------------------------------
# 6. Превью PPTX: собственный SVG-рендер (PowerPoint для проверки недоступен)
# ---------------------------------------------------------------------------------------------
def _svg_fill(el, defs, gid, w, h):
    """a:solidFill / a:gradFill → (атрибут fill, opacity)."""
    if el is None:
        return "none", 1
    tag = etree.QName(el).localname
    if tag == "noFill":
        return "none", 1
    if tag == "solidFill":
        c = el.find(qn("a:srgbClr"))
        al = c.find(qn("a:alpha"))
        return "#" + c.get("val"), (int(al.get("val")) / 100000 if al is not None else 1)
    if tag == "gradFill":
        stops = []
        for gs in el.find(qn("a:gsLst")):
            c = gs.find(qn("a:srgbClr"))
            al = c.find(qn("a:alpha"))
            stops.append((int(gs.get("pos")) / 1000, "#" + c.get("val"), int(al.get("val")) / 100000 if al is not None else 1))
        stop_xml = "".join(f'<stop offset="{p}%" stop-color="{c}" stop-opacity="{a}"/>' for p, c, a in stops)
        lin = el.find(qn("a:lin"))
        if lin is not None:
            ang = int(lin.get("ang")) / 60000
            a = math.radians(ang)
            # градиентная линия через центр, длина — проекция прямоугольника (как scaled="0")
            L = abs(w * math.cos(a)) + abs(h * math.sin(a))
            cx, cy = w / 2, h / 2
            x1, y1 = cx - math.cos(a) * L / 2, cy - math.sin(a) * L / 2
            x2, y2 = cx + math.cos(a) * L / 2, cy + math.sin(a) * L / 2
            defs.append(f'<linearGradient id="{gid}" gradientUnits="userSpaceOnUse" x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}">{stop_xml}</linearGradient>')
        else:
            ftr = el.find(qn("a:path")).find(qn("a:fillToRect"))
            fx, fy = int(ftr.get("l")) / 1000, int(ftr.get("t")) / 1000
            r = math.hypot(max(fx, 100 - fx) / 100 * w, max(fy, 100 - fy) / 100 * h)
            defs.append(f'<radialGradient id="{gid}" gradientUnits="userSpaceOnUse" cx="{fx / 100 * w}" cy="{fy / 100 * h}" r="{r}">{stop_xml}</radialGradient>')
        return f"url(#{gid})", 1
    return "none", 1


def _first_fill(parent):
    for t in ("a:noFill", "a:solidFill", "a:gradFill"):
        el = parent.find(qn(t))
        if el is not None:
            return el
    return None


def render_preview(name, outdir):
    from playwright.sync_api import sync_playwright
    path = ROOT / "decks" / name / "deck.pptx"
    prs = Presentation(path)
    outdir = Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    pages = []
    for si, sl in enumerate(prs.slides, 1):
        defs, body = [], []
        gid = [0]

        def nid():
            gid[0] += 1
            return f"g{si}_{gid[0]}"
        bg = sl._element.find(qn("p:cSld")).find(qn("p:bg"))
        if bg is not None:
            f, o = _svg_fill(_first_fill(bg.find(qn("p:bgPr"))), defs, nid(), SLIDE_W, SLIDE_H)
            body.append(f'<rect width="{SLIDE_W}" height="{SLIDE_H}" fill="{f}" fill-opacity="{o}"/>')
        for sh in sl.shapes:
            el = sh._element
            x, y = (sh.left or 0) / EMU_PX, (sh.top or 0) / EMU_PX
            w, h = (sh.width or 0) / EMU_PX, (sh.height or 0) / EMU_PX
            rot = getattr(sh, "rotation", 0) or 0
            tr = f'translate({x},{y}) rotate({rot},{w / 2},{h / 2})'
            tag = etree.QName(el).localname
            if tag == "pic":
                b64 = base64.b64encode(sh.image.blob).decode()
                body.append(f'<g transform="{tr}"><image width="{w}" height="{h}" preserveAspectRatio="none" href="data:{sh.image.content_type};base64,{b64}"/></g>')
                continue
            spPr = el.find(qn("p:spPr"))
            if tag == "cxnSp":
                xfrm = spPr.find(qn("a:xfrm"))
                fh, fv = xfrm.get("flipH") == "1", xfrm.get("flipV") == "1"
                x1, x2 = (x + w, x) if fh else (x, x + w)
                y1, y2 = (y + h, y) if fv else (y, y + h)
                ln = spPr.find(qn("a:ln"))
                f, o = _svg_fill(_first_fill(ln), defs, nid(), 1, 1)
                lw = int(ln.get("w", "12700")) / EMU_PX
                dash = ' stroke-dasharray="8 6"' if ln.find(qn("a:prstDash")) is not None else ""
                body.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{f}" stroke-opacity="{o}" stroke-width="{lw}" stroke-linecap="round"{dash}/>')
                continue
            geom = spPr.find(qn("a:prstGeom"))
            prst = geom.get("prst") if geom is not None else "rect"
            f, fo = _svg_fill(_first_fill(spPr), defs, nid(), w, h)
            ln = spPr.find(qn("a:ln"))
            stroke = ""
            if ln is not None and ln.find(qn("a:noFill")) is None:
                sf, so = _svg_fill(_first_fill(ln), defs, nid(), w, h)
                lw = int(ln.get("w", "12700")) / EMU_PX
                dash = ' stroke-dasharray="8 6"' if ln.find(qn("a:prstDash")) is not None else ""
                stroke = f' stroke="{sf}" stroke-opacity="{so}" stroke-width="{lw}"{dash}'
            eff = spPr.find(qn("a:effectLst"))
            filt = ""
            if eff is not None and eff.find(qn("a:softEdge")) is not None:
                fidn = nid()
                defs.append(f'<filter id="{fidn}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="30"/></filter>')
                filt = f' filter="url(#{fidn})"'
            if f != "none" or stroke:
                if prst == "ellipse":
                    shape = f'<ellipse cx="{w / 2}" cy="{h / 2}" rx="{w / 2}" ry="{h / 2}"'
                else:
                    rr = 0
                    gd = geom.find(qn("a:avLst")).find(qn("a:gd")) if geom is not None and geom.find(qn("a:avLst")) is not None else None
                    if prst in ("roundRect", "round2SameRect"):
                        adj = int(gd.get("fmla").split()[-1]) / 100000 if gd is not None else 0.16667
                        rr = adj * min(w, h)
                    shape = f'<rect width="{w}" height="{h}" rx="{rr}"'
                body.append(f'<g transform="{tr}">{shape} fill="{f}" fill-opacity="{fo}"{stroke}{filt}/></g>')
            if sh.has_text_frame and sh.text_frame.text.strip():
                body.append(_svg_text(sh, x, y, w, h, rot))
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{SLIDE_W}" height="{SLIDE_H}" viewBox="0 0 {SLIDE_W} {SLIDE_H}">'
               f'<defs>{"".join(defs)}</defs>{"".join(body)}</svg>')
        pages.append(svg)
    with sync_playwright() as p:
        b = _launch(p)
        pg = b.new_page(viewport={"width": SLIDE_W, "height": SLIDE_H})
        for i, svg in enumerate(pages, 1):
            pg.set_content(f"<html><body style='margin:0'>{svg}</body></html>")
            pg.wait_for_timeout(50)
            pg.screenshot(path=str(outdir / f"{name}-{i:02d}.png"))
        b.close()
    return [str(outdir / f"{name}-{i:02d}.png") for i in range(1, len(pages) + 1)]


def _svg_text(sh, x, y, w, h, rot):
    """Текст надписи: Arial (как подставит PowerPoint без Manrope), строки по a:br, точный интервал."""
    tf = sh.text_frame
    bodyPr = tf._txBody.find(qn("a:bodyPr"))
    anchor = bodyPr.get("anchor", "t")
    out = []
    for p in tf.paragraphs:
        algn = {PP_ALIGN.CENTER: "middle", PP_ALIGN.RIGHT: "end"}.get(p.alignment, "start")
        lines, cur = [], []
        for child in p._p:
            ln_ = etree.QName(child).localname
            if ln_ == "r":
                cur.append(child)
            elif ln_ == "br":
                lines.append(cur)
                cur = []
        lines.append(cur)
        sizes = [int(r.find(qn("a:rPr")).get("sz", "1800")) / 100 * 2 for L in lines for r in L if r.find(qn("a:rPr")) is not None] or [24]
        lsp = p._p.find(qn("a:pPr"))
        pitch = None
        if lsp is not None and lsp.find(qn("a:lnSpc")) is not None:
            pitch = int(lsp.find(qn("a:lnSpc")).find(qn("a:spcPts")).get("val")) / 100 * 2
        fs = max(sizes)
        pitch = pitch or fs * 1.15
        total = pitch * len(lines)
        y0 = {"t": 0, "ctr": (h - total) / 2, "b": h - total}.get(anchor, 0)
        ax = {"start": 0, "middle": w / 2, "end": w}[algn]
        marl = int(lsp.get("marL", "0")) / EMU_PX if lsp is not None else 0
        if algn == "start":
            ax = marl
        for k, L in enumerate(lines):
            base = y0 + k * pitch + pitch / 2 + fs * 0.35
            spans = []
            for r in L:
                rp = r.find(qn("a:rPr"))
                sz = int(rp.get("sz", "1800")) / 100 * 2
                bold = "700" if rp.get("b") == "1" else "400"
                f = _first_fill(rp)
                col, op = "#FFFFFF", 1
                if f is not None and etree.QName(f).localname == "solidFill":
                    c = f.find(qn("a:srgbClr"))
                    al = c.find(qn("a:alpha"))
                    col, op = "#" + c.get("val"), (int(al.get("val")) / 100000 if al is not None else 1)
                elif f is not None:
                    c = f.find(qn("a:gsLst"))[0].find(qn("a:srgbClr"))
                    col = "#" + c.get("val")
                spc = int(rp.get("spc", "0")) / 100 * 2
                t = html.escape(r.find(qn("a:t")).text or "")
                spans.append(f'<tspan font-size="{sz}" font-weight="{bold}" fill="{col}" fill-opacity="{op}" letter-spacing="{spc}">{t}</tspan>')
            out.append(f'<text x="{ax}" y="{base}" text-anchor="{algn}" font-family="Arial" xml:space="preserve">{"".join(spans)}</text>')
            if k == 0 and lsp is not None and lsp.find(qn("a:buChar")) is not None:
                out.append(f'<text x="0" y="{base}" font-family="Arial" font-size="{fs}" fill="{col}">{lsp.find(qn("a:buChar")).get("char")}</text>')
    return f'<g transform="translate({x},{y}) rotate({rot},{w / 2},{h / 2})">{"".join(out)}</g>'


# ---------------------------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description="Экспорт презентаций Финкалендаря в PDF и PPTX")
    ap.add_argument("--only", choices=DECKS)
    ap.add_argument("--pdf", action="store_true", help="собрать deck.pdf через qa/tools/shoot.py и сжать без потерь")
    ap.add_argument("--check", action="store_true", help="только проверить готовые файлы")
    ap.add_argument("--preview", help="папка для PNG-превью PPTX (свой SVG-рендер)")
    ap.add_argument("--dump", help="папка для JSON со снятой геометрией (отладка)")
    a = ap.parse_args()
    names = [a.only] if a.only else list(DECKS)
    log = []
    for name in names:
        html_slides = None
        if a.pdf and not a.check:
            build_pdf(name, log)
        if not a.check:
            data = build(name, log)
            html_slides = data["slides"]
            if a.dump:
                Path(a.dump).mkdir(parents=True, exist_ok=True)
                (Path(a.dump) / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        else:
            html_slides = extract_deck(name)["slides"]
        chk = check_pptx(name, html_slides)
        chk["html_finik_per_slide"] = html_finik_count(html_slides)
        chk.update(check_pdf(name))
        log.append({"check": name, **chk})
        if a.preview:
            log.append({"preview": render_preview(name, a.preview)})
    print(json.dumps(log, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
