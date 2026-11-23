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

/** Похоже ли на PDF: сигнатура «%PDF-» в первых 1024 байтах. */
export function looksLikePdf(bytes) {
  const n = Math.min(bytes.length, 1024);
  for (let i = 0; i + 4 < n; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) return true;
  }
  return false;
}

/**
 * PDF → { pages: [{ number, width, height, items: [{ str, x0, x1, y, h }] }], images }.
 * Координаты — как на экране при масштабе 1: x вправо, y вниз, y — базовая линия строки, h — кегль.
 * Повёрнутый текст (водяные знаки, вертикальные подписи) пропускается.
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
    for (let p = 1; p <= doc.numPages; p++) {
      let page;
      try {
        page = await doc.getPage(p);
      } catch (_) {
        continue;
      }
      const vp = page.getViewport({ scale: 1 });
      const out = { number: p, width: vp.width, height: vp.height, items: [] };
      try {
        const tc = await page.getTextContent({ includeMarkedContent: false });
        for (const it of tc.items) {
          if (!it || typeof it.str !== 'string' || !it.str.trim() || !Array.isArray(it.transform)) continue;
          const m = mul(vp.transform, it.transform);
          const sx = Math.hypot(m[0], m[1]);
          const sy = Math.hypot(m[2], m[3]);
          if (!(sx > 0) || !(sy > 0)) continue;
          if (Math.abs(m[1]) > sx * 0.17 || Math.abs(m[2]) > sy * 0.17) continue; // не горизонтально
          const w = Math.abs(Number(it.width) || 0);
          out.items.push({ str: it.str, x0: m[4], x1: m[4] + w, y: m[5], h: sy });
        }
        if (!out.items.length && opts && opts.countImages) {
          const ops = await page.getOperatorList();
          const IMG = new Set([pdfjs.OPS && pdfjs.OPS.paintImageXObject, pdfjs.OPS && pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS && pdfjs.OPS.paintJpegXObject].filter((x) => x != null));
          for (const fn of ops.fnArray) if (IMG.has(fn)) images++;
        }
      } catch (_) {
        // страница с повреждённым содержимым — пропускаем, остальные разбираем
      }
      pages.push(out);
      try { page.cleanup(); } catch (_) { /* нечего чистить */ }
    }
    return { pages, images };
  } finally {
    try { await doc.destroy(); } catch (_) { /* уже закрыт */ }
    // копию байтов затираем: после разбора файл не остаётся в памяти модуля (если воркер забрал буфер, длина уже 0)
    try { data.fill(0); } catch (_) { /* буфер отдан воркеру */ }
  }
}
