// =====================================================================
// Импорт выписок: фрагменты текста PDF → строки и ячейки по координатам.
// Строка — фрагменты с близкой базовой линией (допуск от кегля), внутри строки — сортировка по x.
// «Кусок» (piece) — фрагменты, стоящие вплотную; «ячейка» (cell) — куски с промежутком меньше кегля.
// =====================================================================

import { cleanText } from './text.js';

function median(values, fallback) {
  if (!values.length) return fallback;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

// Фрагмент с несколькими пробелами подряд (моноширинные выписки, текст одной строкой) делим на части,
// координаты — пропорционально позиции символа. Неразрывные пробелы части не разделяют.
function splitItem(it) {
  const raw = String(it.str).replace(/\t/g, '    ');
  if (!/[^ ] {2,}[^ ]/.test(raw)) return [{ text: cleanText(raw), x0: it.x0, x1: it.x1, y: it.y, h: it.h }];
  const cw = raw.length ? (it.x1 - it.x0) / raw.length : 0;
  const parts = [];
  for (const m of raw.matchAll(/[^ ]+(?: [^ ]+)*/g)) {
    const text = cleanText(m[0]);
    if (text) parts.push({ text, x0: it.x0 + m.index * cw, x1: it.x0 + (m.index + m[0].length) * cw, y: it.y, h: it.h });
  }
  return parts;
}

function joinRun(run, h) {
  let text = '';
  for (let i = 0; i < run.length; i++) {
    if (i > 0) {
      const gap = run[i].x0 - run[i - 1].x1;
      const needSpace = gap > 0.12 * h && !/\s$/.test(text) && !/^\s/.test(run[i].text);
      text += needSpace ? ' ' : '';
    }
    text += run[i].text;
  }
  return cleanText(text);
}

function group(items, maxGap, h) {
  const out = [];
  let run = [];
  for (const it of items) {
    if (run.length && it.x0 - run[run.length - 1].x1 > maxGap) {
      out.push({ x0: run[0].x0, x1: Math.max(...run.map((r) => r.x1)), text: joinRun(run, h) });
      run = [];
    }
    run.push(it);
  }
  if (run.length) out.push({ x0: run[0].x0, x1: Math.max(...run.map((r) => r.x1)), text: joinRun(run, h) });
  return out.filter((c) => c.text);
}

/**
 * Страница { number, items } → строки [{ page, y, h, x0, x1, pieces, cells, text }] сверху вниз.
 */
export function buildLines(page) {
  const parts = [];
  for (const it of page.items || []) for (const p of splitItem(it)) if (p.text) parts.push(p);
  if (!parts.length) return [];
  const hMed = median(parts.map((p) => p.h).filter((h) => h > 0), 10);
  parts.sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const raw = [];
  for (const p of parts) {
    const line = raw[raw.length - 1];
    const tol = Math.max(1, 0.45 * Math.min(line ? line.h : p.h, p.h || hMed));
    if (line && Math.abs(p.y - line.y) <= tol) {
      line.items.push(p);
      line.h = Math.max(line.h, p.h);
    } else {
      raw.push({ y: p.y, h: p.h || hMed, items: [p] });
    }
  }
  return raw.map((line) => {
    const items = line.items.sort((a, b) => a.x0 - b.x0);
    const h = line.h;
    const pieces = group(items, 0.25 * h, h);
    const cells = group(items, 0.9 * h, h);
    return {
      page: page.number,
      ph: page.height || 0,
      y: line.y,
      h,
      x0: items[0].x0,
      x1: Math.max(...items.map((i) => i.x1)),
      pieces,
      cells,
      text: cleanText(cells.map((c) => c.text).join(' ')),
    };
  });
}

/** Медианный кегль строк. */
export function medianHeight(lines) {
  return median(lines.map((l) => l.h).filter((h) => h > 0), 10);
}
