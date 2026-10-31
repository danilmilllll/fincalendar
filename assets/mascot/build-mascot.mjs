// Собирает assets/mascot/finik-{calm,alert,happy,think}.svg тем же генератором,
// что используют презентации (decks/_shared/finik.js).
// Запуск из корня репозитория: node assets/mascot/build-mascot.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', '..', 'decks', '_shared', 'finik.js'), 'utf8');
const sandbox = {};
vm.runInNewContext(src, sandbox, { filename: 'finik.js' });
const finikSVG = sandbox.finikSVG;

// Цифра дня по умолчанию: 25 — аванс, 26 — аренда, 10 — зарплата.
const files = [
  ['calm', 25],
  ['alert', 26],
  ['happy', 10],
  ['think', 25],
];

for (const [mood, day] of files) {
  const svg = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    finikSVG(mood, day, { idPrefix: `finik-${mood}-` }) + '\n';
  const out = join(here, `finik-${mood}.svg`);
  writeFileSync(out, svg, 'utf8');
  console.log(`finik-${mood}.svg  день ${day}  ${svg.length} байт`);
}
