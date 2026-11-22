// Сборка самодостаточного demo/index.html: node demo/build.mjs (Node 18+, без зависимостей).
// Читает: data/mock-bank-api.json, data/production-calendar-2026.json, demo/copy.md (тексты),
// demo/model.js (модель), demo/src/app.js (рендер и события), demo/src/styles.css, demo/src/template.html.
// Модель и рендер встраиваются одним <script type="module"> (с file:// внешний модуль по src не грузится),
// данные — в <script type="application/json" id="bank-api"> и id="calendar-2026", тексты — id="copy-ru".
import { readFileSync, writeFileSync } from 'node:fs';

const here = (p) => new URL(p, import.meta.url);
const read = (p) => readFileSync(here(p), 'utf8');
const fail = (msg) => { console.error(`build: ошибка — ${msg}`); process.exit(1); };

// ---------- тексты из demo/copy.md ----------
const NBSP = '\u00A0';
// \u043F\u0435\u0440\u0435\u0434 \u0442\u0438\u0440\u0435 \u2014 \u043D\u0435\u0440\u0430\u0437\u0440\u044B\u0432\u043D\u044B\u0439 \u043F\u0440\u043E\u0431\u0435\u043B (copy.md, \u0440\u0430\u0437\u0434\u0435\u043B 0; C-41): \u0432 \u0442\u0430\u0431\u043B\u0438\u0446\u0430\u0445 \u0442\u0438\u0440\u0435 \u0437\u0430\u043F\u0438\u0441\u0430\u043D\u043E \u0441 \u043E\u0431\u044B\u0447\u043D\u044B\u043C, \u0447\u0442\u043E\u0431\u044B \u0444\u0430\u0439\u043B \u0447\u0438\u0442\u0430\u043B\u0441\u044F
const clean = (s) => s.replace(/&nbsp;/g, NBSP).replace(/\\\|/g, '|').replace(/ +\u2014/g, `${NBSP}\u2014`).trim();
const unkey = (s) => s.replace(/^`|`$/g, '').trim();
const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
const PAYOUT_IDS = { 'аванс': 'advance', 'зарплата': 'salary', 'отпускные': 'vacation_pay' };

function parseCopy(md) {
  const out = { t: {}, chars: {}, names: {}, payouts: {}, weekdays: [], months: [] };
  const dup = [];
  let header = null;
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('|')) { header = null; continue; }
    const cells = splitRow(line);
    if (!header) { header = cells; continue; }
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    const h0 = header[0];
    if (h0 === 'Ключ' && header[1] === 'Сетка') {
      const key = unkey(cells[0]);
      const lines = (s) => clean(s).split(/\s+\/\s+/).filter((x) => x && x !== '—');
      out.chars[key] = { grid: lines(cells[1]), fallback: lines(cells[2]), legend: clean(cells[3]) === '—' ? '' : clean(cells[3]), full: clean(cells[4]).split(/\s+\/\s+/), color: unkey(clean(cells[5]).replace(/\s*\+.*$/, '')) };
    } else if (h0 === 'Ключ') {
      const ti = header.indexOf('Текст');
      if (ti < 0) continue;
      const key = unkey(cells[0]);
      if (!/^[a-z0-9_.]+$/.test(key)) continue;
      const text = clean(cells[ti] || '');
      if (key in out.t && out.t[key] !== text) dup.push(key);
      out.t[key] = text;
    } else if (h0 === 'id') {
      out.names[unkey(cells[0])] = { name: clean(cells[1]), lc: clean(cells[2]), acc: clean(cells[3]) };
    } else if (h0 === 'Выплата') {
      const id = PAYOUT_IDS[clean(cells[0])];
      if (id) out.payouts[id] = { cap: clean(cells[1]), nom: clean(cells[2]), gen: clean(cells[3]) };
    } else if (h0 === 'Короткое') {
      out.weekdays.push({ short: clean(cells[0]), name: clean(cells[1]), acc: clean(cells[2]), datPl: clean(cells[3]) });
    } else if (h0 === '`{month}`') {
      out.months.push({ name: clean(cells[0]), gen: clean(cells[1]), prep: clean(cells[2]) });
    }
  }
  return { copy: out, dup };
}

// ---------- модель и рендер ----------
function stripExports(src) {
  if (/^\s*export\s+(default|\{|\*)/m.test(src)) fail('model.js: допускаются только «export function» и «export const»');
  if (/^\s*import\s/m.test(src)) fail('model.js не должен ничего импортировать');
  return src.replace(/^export\s+(?=(async\s+)?function|const|let|class)/gm, '');
}
const IMPORT_RE = /^import\s*\{([\s\S]*?)\}\s*from\s*['"]\.\.\/model\.js['"];?[ \t]*$/m;
const jsonForScript = (obj, indent) => JSON.stringify(obj, null, indent).replace(/</g, '\\u003c');

const api = JSON.parse(read('../data/mock-bank-api.json'));
const cal = JSON.parse(read('../data/production-calendar-2026.json'));
const { copy, dup } = parseCopy(read('copy.md'));
const modelSrc = read('model.js');
const appSrc = read('src/app.js');
const css = read('src/styles.css');
const tpl = read('src/template.html');

// Модель — в замыкании: наружу выходят только экспортируемые функции, внутренние имена не конфликтуют с рендером.
const exported = [...modelSrc.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
const im = appSrc.match(IMPORT_RE);
if (!im) fail('src/app.js должен начинаться с «import { … } from \'../model.js\'»');
const imported = im[1].split(',').map((s) => s.trim()).filter(Boolean);
const unknown = imported.filter((n) => !exported.includes(n));
if (unknown.length) fail(`app.js импортирует то, чего нет в model.js: ${unknown.join(', ')}`);
const model = `// ===== demo/model.js (встроено сборкой) =====\nconst { ${imported.join(', ')} } = (() => {\n${stripExports(modelSrc)}\nreturn { ${exported.join(', ')} };\n})();`;
const app = `// ===== demo/src/app.js (встроено сборкой) =====\n${appSrc.replace(IMPORT_RE, '')}`;

// проверки текстов: все статические ключи из app.js есть в copy.md — и в вызовах t()/te(), и в строковых литералах
// вида 'экран.блок.элемент' (ключи, выбранные тернарным оператором); у лимита трат — ещё и вариант «_from» (C-36)
const used = new Set([...appSrc.matchAll(/\bte?\(\s*'([a-z0-9_.]+)'/g)].map((m) => m[1]));
const KEY_PREFIX = /'((?:app|load|common|sheet|hdr|tab|month|cal|found|manual|day|offer|offers|savings|why|year|add|settings|about|api|score|panel|try|toast|err|aria)\.[a-z0-9_]+(?:\.[a-z0-9_]+)*)'/g;
for (const m of appSrc.matchAll(KEY_PREFIX)) used.add(m[1]);
for (const m of appSrc.matchAll(/\bcut(?:Title|Key)\([^,]+,\s*'([a-z0-9_.]+)'/g)) { used.add(m[1]); used.add(`${m[1]}_from`); }
const missing = [...used].filter((k) => !(k in copy.t));
if (missing.length) fail(`в demo/copy.md нет ключей: ${missing.join(', ')}`);
if (copy.months.length !== 12 || copy.weekdays.length !== 7) fail('словари месяцев и дней недели в copy.md не разобраны');
for (const k of ['short', 'payout', 'payment', 'busy', 'quiet', 'off', 'normal']) if (!copy.chars[k]) fail(`нет подписи характера дня «${k}»`);
if (dup.length) console.warn(`build: предупреждение — ключи с разными текстами: ${dup.join(', ')}`);

const script = `${model}\n\n${app}`;
if (/<\/script/i.test(script)) fail('во встроенном коде есть «</script»');
if (/<\/script/i.test(css)) fail('в стилях есть «</script»');

// сначала тексты шаблона ({{ключ}} из copy.md), потом вставки — чтобы не трогать код и данные
const html = tpl
  .replace(/\{\{([a-z0-9_.]+)\}\}/g, (_, k) => {
    if (!(k in copy.t)) fail(`template.html: нет ключа ${k}`);
    return copy.t[k].replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  })
  .replace('/*@CSS@*/', () => css.trim())
  .replace('@BANK_API@', () => jsonForScript(api, 2))
  .replace('@CALENDAR@', () => jsonForScript(cal, 2))
  .replace('@COPY@', () => jsonForScript(copy))
  .replace('/*@SCRIPT@*/', () => `\n${script}\n`);

writeFileSync(here('index.html'), html);
console.log(`build: demo/index.html — ${(Buffer.byteLength(html) / 1024).toFixed(0)} КБ; текстов ${Object.keys(copy.t).length}, ключей в рендере ${used.size}; операций в API ${api.transactions.length}`);
