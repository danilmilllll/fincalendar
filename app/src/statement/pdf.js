// =====================================================================
// Импорт выписок: извлечение текста PDF через pdf.js с координатами.
// pdf.js передаётся снаружи (opts.pdfjs): в браузере — globalThis.pdfjsLib, в Node — tools/statement-cli.mjs.
// Только чтение текста: без шрифтов, без eval, без сети; исходные байты после разбора не хранятся.
// =====================================================================

import { StatementError, LIMITS } from './errors.js';

/** Параметры pdf.js: без исполнения кода из PDF, без загрузки шрифтов и внешних ресурсов. */
export const PDFJS_OPTIONS = Object.freeze({
  isEvalSupported: false,
  disableFontFace: true,
  useSystemFonts: false,
  disableAutoFetch: true,
  disableStream: true,
  disableRange: true,
  stopAtErrors: false,
  enableXfa: false,
  isOffscreenCanvasSupported: false,
  fontExtraProperties: false,
  useWorkerFetch: false,
  verbosity: 0,
});

function mul(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

// Направления строки текста на экране (y вниз): 0° — слева направо, 90° — сверху вниз (страница повёрнута
// по часовой стрелке), 180° — вверх ногами, 270° — снизу вверх.
const DIRECTIONS = Object.freeze({ 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] });
const TILT = 0.17; // ≈ 10°: строка, наклонённая сильнее, — водяной знак или подпись сбоку

/** Направление базовой линии фрагмента, если оно близко к одному из четырёх: 0, 90, 180, 270 или null. */
function cardinalOf(dx, dy) {
  for (const [deg, [ux, uy]] of Object.entries(DIRECTIONS)) {
    if (dx * ux + dy * uy > 0 && Math.abs(dx * uy - dy * ux) <= TILT) return Number(deg);
  }
  return null;
}

/**
 * Фрагменты страницы → строки «как читает человек». Основное направление — то, в котором больше всего
 * символов: если страницу повернули при сохранении (весь текст идёт сверху вниз или вверх ногами),
 * координаты поворачиваются так, чтобы строки снова шли слева направо; фрагменты другого направления
 * (водяные знаки, подписи вдоль поля) пропускаются.
 */
export function orientItems(raw, width, height) {
  const counts = new Map();
  for (const r of raw) {
    const deg = cardinalOf(r.m[0] / r.sx, r.m[1] / r.sx);
    if (deg != null) counts.set(deg, (counts.get(deg) || 0) + r.str.length);
  }
  let dom = 0;
  let best = 0;
  for (const [deg, n] of counts) if (n > best || (n === best && deg === 0)) { best = n; dom = deg; }
  const [ux, uy] = DIRECTIONS[dom];
  // поворот: x' — вдоль строки, y' — от строки к следующей строке; затем сдвиг в положительные координаты
  const rot = (x, y) => [x * ux + y * uy, y * ux - x * uy];
  const corners = [rot(0, 0), rot(width, 0), rot(0, height), rot(width, height)];
  const minX = Math.min(...corners.map((c) => c[0]));
  const minY = Math.min(...corners.map((c) => c[1]));
  const items = [];
  for (const r of raw) {
    const [a, b, c, d, e, f] = r.m;
    const dx = a / r.sx;
    const dy = b / r.sx;
    if (dx * ux + dy * uy <= 0 || Math.abs(dx * uy - dy * ux) > TILT) continue; // другое направление
    if (Math.abs((c * ux + d * uy) / r.sy) > TILT) continue; // наклонённые или перекошенные буквы
    const [x, y] = rot(e, f);
    items.push({ str: r.str, x0: x - minX, x1: x - minX + r.w, y: y - minY, h: r.sy });
  }
  const turned = dom === 90 || dom === 270;
  return { items, rotation: dom, width: turned ? height : width, height: turned ? width : height };
}

/** Похоже ли на PDF: сигнатура «%PDF-» в первых 1024 байтах. */
export function looksLikePdf(bytes) {
  const n = Math.min(bytes.length, 1024);
  for (let i = 0; i + 4 < n; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) return true;
  }
  return false;
}

/** Сколько на странице картинок и контуров — по списку операций рисования (только для страниц почти без текста). */
async function countMarks(page, pdfjs) {
  const OPS = (pdfjs && pdfjs.OPS) || {};
  const IMG = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintJpegXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat].filter((x) => x != null));
  const PATH = OPS.constructPath;
  const ops = await page.getOperatorList();
  let images = 0;
  let paths = 0;
  for (const fn of ops.fnArray) {
    if (IMG.has(fn)) images++;
    else if (fn === PATH) paths++;
  }
  return { images, paths };
}

/**
 * PDF → { pages: [{ number, width, height, items: [{ str, x0, x1, y, h }], rotation? }], images, paths }.
 * Координаты — как на экране при масштабе 1: x вправо, y вниз, y — базовая линия строки, h — кегль.
 * Страница, сохранённая повёрнутой, приводится к строкам слева направо (rotation — на сколько градусов
 * был повёрнут текст); текст другого направления (водяные знаки, вертикальные подписи) пропускается.
 * opts.countMarks — на страницах почти без текста посчитать картинки и контуры: так скан или текст,
 * переведённый в кривые (images, paths > 0), отличается от пустого файла. Подсчёт останавливается
 * на первой странице, где что-то нарисовано.
 */
export async function extractPdfText(bytes, opts) {
  const pdfjs = opts && opts.pdfjs;
  if (!pdfjs || typeof pdfjs.getDocument !== 'function') throw new StatementError('not_supported', 'internal');
  const maxPages = (opts && opts.maxPages) || LIMITS.maxPages;
  // копия: настоящий воркер pdf.js забирает буфер себе, исходный массив вызывающего не должен опустеть
  const data = new Uint8Array(bytes);
  const task = pdfjs.getDocument({ ...PDFJS_OPTIONS, data, password: (opts && opts.password) || undefined });
  let doc = null;
  try {
    doc = await task.promise;
  } catch (e) {
    const name = e && e.name;
    try { await task.destroy(); } catch (_) { /* уже закрыт */ }
    try { data.fill(0); } catch (_) { /* буфер отдан воркеру */ }
    if (name === 'PasswordException') throw new StatementError('encrypted', e.code === 2 ? 'encrypted_wrong' : 'encrypted');
    if (name === 'MissingPDFException') throw new StatementError('empty');
    throw new StatementError('not_supported', 'damaged');
  }
  try {
    if (doc.numPages > maxPages) throw new StatementError('too_large');
    const pages = [];
    let images = 0;
    let paths = 0;
    for (let p = 1; p <= doc.numPages; p++) {
      let page;
      try {
        page = await doc.getPage(p);
      } catch (_) {
        continue;
      }
      const vp = page.getViewport({ scale: 1 });
      let out = { number: p, width: vp.width, height: vp.height, items: [] };
      try {
        const tc = await page.getTextContent({ includeMarkedContent: false });
        const raw = [];
        for (const it of tc.items) {
          if (!it || typeof it.str !== 'string' || !it.str.trim() || !Array.isArray(it.transform)) continue;
          const m = mul(vp.transform, it.transform);
          const sx = Math.hypot(m[0], m[1]);
          const sy = Math.hypot(m[2], m[3]);
          if (!(sx > 0) || !(sy > 0)) continue;
          raw.push({ str: it.str, m, sx, sy, w: Math.abs(Number(it.width) || 0) });
        }
        const o = orientItems(raw, vp.width, vp.height);
        out = { number: p, width: o.width, height: o.height, items: o.items };
        if (o.rotation) out.rotation = o.rotation;
        const textChars = out.items.reduce((s, it) => s + it.str.trim().length, 0);
        if (opts && opts.countMarks && textChars < 40 && !images && paths < 10) {
          try {
            const marks = await countMarks(page, pdfjs);
            images += marks.images;
            paths += marks.paths;
          } catch (_) {
            // список операций недоступен — считаем страницу пустой
          }
        }
      } catch (_) {
        // страница с повреждённым содержимым — пропускаем, остальные разбираем
      }
      pages.push(out);
      try { page.cleanup(); } catch (_) { /* нечего чистить */ }
    }
    return { pages, images, paths };
  } finally {
    try { await doc.destroy(); } catch (_) { /* уже закрыт */ }
    // копию байтов затираем: после разбора файл не остаётся в памяти модуля (если воркер забрал буфер, длина уже 0)
    try { data.fill(0); } catch (_) { /* буфер отдан воркеру */ }
  }
}
