// Старый движок без lookbehind в регулярных выражениях (Safari до 16.4, старые WebView):
// модули разбора и категорий загружаются, категории работают, импорт честно отвечает «не поддерживается».
// Движок имитируется подменой RegExp до первой загрузки модулей; файл запускается отдельным процессом.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const NativeRegExp = RegExp;
function NoLookbehindRegExp(source, flags) {
  const src = source instanceof NativeRegExp ? source.source : String(source);
  if (/\(\?<[!=]/.test(src)) throw new SyntaxError('Invalid regular expression: lookbehind is not supported');
  return new NativeRegExp(source, flags);
}
NoLookbehindRegExp.prototype = NativeRegExp.prototype;

test('Без lookbehind: модули загружаются, категории работают, импорт — not_supported/engine', async () => {
  globalThis.RegExp = NoLookbehindRegExp;
  try {
    const statement = await import('../src/statement/index.js');
    const categories = await import('../src/categories.js');
    assert.equal(categories.categorize({ amount: -300, type: 'card', mcc: 5411 }), 'groceries');
    assert.equal(categories.categoryByText('Билеты в кино').id, 'entertainment');
    assert.equal(categories.categoryByText('Оплата ЖКУ').id, 'utilities');
    const r = await statement.importStatement({ text: 'Дата;Описание;Сумма\n01.09.2026;Кафе «Ветка»;-410,00\n' }, {});
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'not_supported');
    assert.equal(r.error.reason, 'engine');
    assert.match(r.error.message, /браузер/);
  } finally {
    globalThis.RegExp = NativeRegExp;
  }
});
